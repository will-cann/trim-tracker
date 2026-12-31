import { Handler } from '@netlify/functions';
import { sql, pool } from './utils/db';
import { resolveContext } from './utils/auth';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const { templateId, name, strain, notes, inputMaterial, targetProduct, sourcePackageIds, sourcePackageQuantities, plannedStart, stepEquipment, status, sourcePlanningSessionId, spec } = JSON.parse(event.body || '{}');
        if (!templateId || !name) {
            return { statusCode: 400, body: JSON.stringify({ error: 'templateId and name are required' }) };
        }
        // Run-kind settings (pre-roll cone size etc., migration 079). Plain objects only.
        const runSpec: Record<string, unknown> | null = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : null;
        const initialStatus = status === 'active' || status === 'planned' ? status : 'planned';
        const startedAt = initialStatus === 'active' ? new Date().toISOString() : null;

        // Get template + steps
        const [templateResult, stepsResult] = await Promise.all([
            sql`SELECT accepted_inputs FROM process_templates WHERE id = ${templateId} AND company_id = ${context.companyId}`,
            sql`SELECT * FROM process_steps WHERE template_id = ${templateId} ORDER BY step_order ASC`,
        ]);

        if (templateResult.rows.length === 0) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Template not found' }) };
        }

        const acceptedInputs: string[] = templateResult.rows[0].accepted_inputs || [];

        // Validate source packages against the template's accepted_inputs
        if (acceptedInputs.length > 0 && sourcePackageIds && Array.isArray(sourcePackageIds) && sourcePackageIds.length > 0) {
            const { rows: pkgRows } = await sql`
                SELECT id, package_type FROM packages
                WHERE id = ANY(${sourcePackageIds}) AND company_id = ${context.companyId}
            `;
            const rejected = pkgRows.filter(p => !acceptedInputs.includes(p.package_type));
            if (rejected.length > 0) {
                const rejectedTypes = [...new Set(rejected.map(p => p.package_type))].join(', ');
                return {
                    statusCode: 400,
                    body: JSON.stringify({
                        error: `Template does not accept input type(s): ${rejectedTypes}. Accepted: ${acceptedInputs.join(', ')}`,
                    }),
                };
            }
        }

        // Auto-derive input material from template's first step if not explicitly provided
        const derivedInputMaterial = inputMaterial
            || (stepsResult.rows.length > 0 ? stepsResult.rows[0].input_type : null);

        const client = await pool.connect();

        try {
            await client.query('BEGIN');

            // Create the run
            // `spec` is only written when provided so a deploy ahead of migration 079 still creates plain runs.
            const runResult = await client.query(
                `INSERT INTO extraction_runs (company_id, template_id, name, strain, input_material, target_product, status, planned_start, started_at, notes, source_planning_session_id${runSpec ? ', spec' : ''})
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11${runSpec ? ', $12' : ''})
                 RETURNING *`,
                [
                    context.companyId, templateId, name.trim(), strain?.trim() || null, derivedInputMaterial, targetProduct || null, initialStatus, plannedStart || null, startedAt, notes?.trim() || null, sourcePlanningSessionId || null,
                    ...(runSpec ? [JSON.stringify(runSpec)] : []),
                ]
            );
            const run = runResult.rows[0];

            // Link source packages with optional quantity_used
            const qtyMap: Record<string, number> = sourcePackageQuantities || {};
            if (sourcePackageIds && Array.isArray(sourcePackageIds)) {
                for (const pkgId of sourcePackageIds) {
                    const qtyUsed = qtyMap[pkgId] ?? null;
                    await client.query(
                        `INSERT INTO extraction_run_sources (run_id, package_id, quantity_used) VALUES ($1, $2, $3)`,
                        [run.id, pkgId, qtyUsed]
                    );
                }
                // Also set source_package_id to the first one for backwards compat
                if (sourcePackageIds.length > 0) {
                    await client.query(
                        `UPDATE extraction_runs SET source_package_id = $1 WHERE id = $2`,
                        [sourcePackageIds[0], run.id]
                    );
                }
            }

            // stepEquipment is a map of stepOrder -> equipmentId from the user's confirmation.
            // When empty (AI-created runs), auto-assign by matching equipment_type.
            const equipMap: Record<number, string> = stepEquipment || {};
            if (Object.keys(equipMap).length === 0) {
                const { rows: equipRows } = await client.query(
                    `SELECT id, equipment_type FROM extraction_equipment
                     WHERE company_id = $1 AND status = 'available'
                     ORDER BY name`,
                    [context.companyId]
                );
                const usedIds = new Set<string>();
                for (const ts of stepsResult.rows) {
                    if (!ts.equipment_type) continue;
                    const match = equipRows.find(
                        (e: { id: string; equipment_type: string }) => e.equipment_type === ts.equipment_type && !usedIds.has(e.id)
                    );
                    if (match) {
                        equipMap[ts.step_order] = match.id;
                        usedIds.add(match.id);
                    }
                }
            }

            // Create run steps from template. The photo requirement is snapshotted
            // here (migration 080): editing the SOP later re-keys its steps, so the
            // Finalize gate must read the run's own copy, not the template.
            const steps = [];
            for (const ts of stepsResult.rows) {
                const equipId = equipMap[ts.step_order] || null;
                const stepResult = await client.query(
                    `INSERT INTO extraction_run_steps (run_id, template_step_id, step_order, name, status, is_optional, equipment_id, description,
                                                       requires_photo, photo_prompt, photo_min_count)
                     VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, $10)
                     RETURNING *`,
                    [run.id, ts.id, ts.step_order, ts.name, ts.is_optional, equipId, ts.description || null,
                     ts.requires_photo === true, ts.requires_photo === true ? (ts.photo_prompt || null) : null, clampPhotoCount(ts.photo_min_count)]
                );
                steps.push(stepResult.rows[0]);
            }

            await client.query('COMMIT');

            return {
                statusCode: 201,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: run.id,
                    companyId: run.company_id,
                    templateId: run.template_id,
                    name: run.name,
                    strain: run.strain,
                    inputMaterial: run.input_material,
                    status: run.status,
                    targetProduct: run.target_product,
                    plannedStart: run.planned_start,
                    notes: run.notes,
                    spec: run.spec ?? null,
                    steps: steps.map(s => ({
                        id: s.id,
                        runId: s.run_id,
                        templateStepId: s.template_step_id,
                        stepOrder: s.step_order,
                        name: s.name,
                        status: s.status,
                        inputWeightG: null,
                        outputWeightG: null,
                        yieldPct: null,
                        equipmentId: s.equipment_id,
                        isOptional: s.is_optional,
                        startedAt: null,
                        completedAt: null,
                        notes: null,
                        requiresPhoto: s.requires_photo === true,
                        photoPrompt: s.photo_prompt || null,
                        photoMinCount: clampPhotoCount(s.photo_min_count),
                        photos: [],
                    })),
                    createdAt: run.created_at,
                    updatedAt: run.updated_at,
                }),
            };
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('Error creating extraction run:', error);
        return { statusCode: 500, body: JSON.stringify({ error: 'Failed to create extraction run' }) };
    }
};

function clampPhotoCount(v: unknown): number {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, 6) : 1;
}
