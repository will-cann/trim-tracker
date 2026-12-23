import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext } from './utils/auth';
import { tableRoomRollups } from './utils/tableScores';
import { licenseScopeParam, loadReadScope, requireRead } from './utils/readScope';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        // The plant map reads plants, plant batches and rooms; `plants` is the
        // gating entity (cultivation / compliance per the read matrix).
        const denied = requireRead(context, 'plants');
        if (denied) return denied;
        const scope = await loadReadScope(context);
        // Plants / rooms carry a licence only once Metrc-synced (`metrc_license`);
        // NeuroCann-native rows stay visible to a licence-scoped user.
        const lic = licenseScopeParam(scope);

        const phase = event.queryStringParameters?.phase;
        if (!phase || !['nursery', 'vegetative', 'flowering'].includes(phase)) {
            return {
                statusCode: 400,
                body: JSON.stringify({ error: 'Invalid phase. Must be nursery, vegetative, or flowering.' }),
            };
        }

        let rows: any[];

        if (phase === 'nursery') {
            const result = await sql`
                SELECT
                    r.id AS room_id,
                    r.name AS room_name,
                    pb.strain_name,
                    (pb.untracked_count + pb.tracked_count) AS plant_count,
                    pb.plant_health,
                    pb.contaminants,
                    pb.planted_date::text AS phase_date,
                    NULL::text AS harvest_date
                FROM rooms r
                JOIN plant_batches pb ON pb.room_id = r.id AND pb.company_id = r.company_id
                WHERE r.company_id = ${context.companyId}
                    AND r.room_type = 'nursery'
                    AND (${lic}::text[] IS NULL OR pb.metrc_license IS NULL OR pb.metrc_license = ANY(${lic}::text[]))
                ORDER BY r.name
            `;
            // Compute uppot date: planted_date + 14 days (clone rooting period)
            rows = result.rows.map((r: any) => {
                let flipDate = null;
                if (r.phase_date) {
                    const d = new Date(r.phase_date);
                    d.setDate(d.getDate() + 14);
                    flipDate = d.toISOString().split('T')[0];
                }
                return { ...r, flip_date: flipDate };
            });
        } else if (phase === 'vegetative') {
            // Fetch veg plants and strain veg_length_days separately to avoid
            // complex LEFT JOIN in tagged template
            const result = await sql`
                SELECT
                    r.id AS room_id,
                    r.name AS room_name,
                    p.strain_name,
                    1 AS plant_count,
                    p.plant_health,
                    p.contaminants,
                    p.vegetative_date::text AS phase_date,
                    NULL::text AS harvest_date
                FROM plants p
                JOIN rooms r ON r.id = p.room_id AND r.company_id = p.company_id
                WHERE p.company_id = ${context.companyId}
                    AND p.growth_phase = ${phase}
                    AND (${lic}::text[] IS NULL OR p.metrc_license IS NULL OR p.metrc_license = ANY(${lic}::text[]))
                ORDER BY r.name
            `;

            // Fetch strain veg lengths for flip date calculation
            const { rows: strainRows } = await sql`
                SELECT LOWER(name) AS name, default_veg_days
                FROM strains
                WHERE company_id = ${context.companyId} AND default_veg_days IS NOT NULL
            `;
            const vegLengthMap = new Map(strainRows.map((s: any) => [s.name, s.default_veg_days]));

            rows = result.rows.map((r: any) => {
                const vegDays = vegLengthMap.get(r.strain_name?.toLowerCase());
                let flipDate = null;
                if (vegDays && r.phase_date) {
                    const d = new Date(r.phase_date);
                    d.setDate(d.getDate() + vegDays);
                    flipDate = d.toISOString().split('T')[0];
                }
                return { ...r, flip_date: flipDate };
            });
        } else {
            const result = await sql`
                SELECT
                    r.id AS room_id,
                    r.name AS room_name,
                    p.strain_name,
                    1 AS plant_count,
                    p.plant_health,
                    p.contaminants,
                    p.flowering_date::text AS phase_date,
                    p.target_harvest_date::text AS harvest_date,
                    NULL::text AS flip_date
                FROM plants p
                JOIN rooms r ON r.id = p.room_id AND r.company_id = p.company_id
                WHERE p.company_id = ${context.companyId}
                    AND p.growth_phase = ${phase}
                    AND (${lic}::text[] IS NULL OR p.metrc_license IS NULL OR p.metrc_license = ANY(${lic}::text[]))
                ORDER BY r.name
            `;
            rows = result.rows;
        }

        // Aggregate in JS — cleaner than fighting with array unnest in tagged templates
        const roomMap = new Map<string, {
            roomId: string;
            totalPlants: number;
            strains: Set<string>;
            healthSum: number;
            healthCount: number;
            /** Rooms tracked by table: health from their bud-rot scores (see tableRoomRollups). */
            healthOverride?: number;
            contaminants: Set<string>;
            phaseDates: Set<string>;
            harvestDates: Set<string>;
            flipDates: Set<string>;
        }>();

        for (const row of rows) {
            let room = roomMap.get(row.room_name);
            if (!room) {
                room = {
                    roomId: row.room_id,
                    totalPlants: 0,
                    strains: new Set(),
                    healthSum: 0,
                    healthCount: 0,
                    contaminants: new Set(),
                    phaseDates: new Set(),
                    harvestDates: new Set(),
                    flipDates: new Set(),
                };
                roomMap.set(row.room_name, room);
            }

            room.totalPlants += row.plant_count;
            room.strains.add(row.strain_name);
            room.healthSum += row.plant_health * row.plant_count;
            room.healthCount += row.plant_count;

            if (Array.isArray(row.contaminants)) {
                for (const c of row.contaminants) room.contaminants.add(c);
            }
            if (row.phase_date) room.phaseDates.add(row.phase_date);
            if (row.harvest_date) room.harvestDates.add(row.harvest_date);
            if (row.flip_date) room.flipDates.add(row.flip_date);
        }

        // Rooms scored by table (sheet imports) carry their health on the tables,
        // not on plant rows, which Metrc never scores. Roll the scores up so the
        // card agrees with the map, and list rooms that exist only as tables.
        if (phase === 'flowering') {
            const rollups = await tableRoomRollups(context.companyId);
            for (const t of rollups.values()) {
                let room = roomMap.get(t.roomName);
                if (!room) {
                    room = {
                        roomId: t.roomId, totalPlants: t.plants, strains: new Set(t.strains), healthSum: 0, healthCount: 0,
                        contaminants: new Set(), phaseDates: new Set(), harvestDates: new Set(), flipDates: new Set(),
                    };
                    roomMap.set(t.roomName, room);
                }
                const plantDerived = room.healthCount > 0 ? Math.round(room.healthSum / room.healthCount) : null;
                room.healthOverride = plantDerived == null ? t.health : Math.min(plantDerived, t.health);
                for (const c of t.contaminants) room.contaminants.add(c);
            }
        }

        const plantMap: Record<string, any> = {};
        for (const [name, room] of roomMap) {
            plantMap[name] = {
                roomId: room.roomId,
                totalPlants: room.totalPlants,
                totalStrains: room.strains.size,
                strains: [...room.strains].sort(),
                plantHealth: room.healthOverride ?? (room.healthCount > 0 ? Math.round(room.healthSum / room.healthCount) : 100),
                contaminants: [...room.contaminants].sort(),
                phaseDates: [...room.phaseDates].sort(),
                harvestDates: [...room.harvestDates].sort(),
                flipDates: [...room.flipDates].sort(),
            };
        }

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(plantMap),
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const stack = error instanceof Error ? error.stack : '';
        console.error('Error fetching plant map:', msg, stack);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to fetch plant map', detail: msg }),
        };
    }
};
