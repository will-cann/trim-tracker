import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, authorize } from './utils/auth';
import { applyProfilePermissions, parseProfilePermissions, profilePermissionFields } from './utils/teamInvite';
import { isUndefinedColumn } from './utils/readScope';

/** Re-read the row with the §2.6 fields (joined seat from users); legacy shape pre-migration. */
async function reloadProfile(profileId: string, companyId: string) {
    try {
        const { rows } = await sql`
            SELECT tp.id, tp.name, tp.status, tp.role, tp.email, tp.departments, tp.user_id,
                   tp.invited_at, tp.invite_status, tp.created_at,
                   tp.license_scope, tp.can_view_financials, tp.metrc_write_seat_requested,
                   u.metrc_write_seat, u.metrc_seat_granted_at
            FROM trimmer_profiles tp
            LEFT JOIN users u ON u.id = tp.user_id AND u.company_id = tp.company_id
            WHERE tp.id = ${profileId} AND tp.company_id = ${companyId}
        `;
        return rows[0];
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
        return null;
    }
}

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const body = JSON.parse(event.body || '{}');
        const { profileId, name, role, email, status, departments } = body;

        if (!profileId) {
            return { statusCode: 400, body: JSON.stringify({ error: 'profileId is required' }) };
        }

        const parsedPerms = parseProfilePermissions(body);
        if (!parsedPerms.ok) {
            return { statusCode: 400, body: JSON.stringify({ error: parsedPerms.error }) };
        }
        if (parsedPerms.needsDirector) {
            const denied = authorize(context, 'director');
            if (denied) return denied;
        }

        // Verify ownership
        const existing = await sql`
            SELECT company_id FROM trimmer_profiles WHERE id = ${profileId}
        `;
        if (existing.rows.length === 0) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Profile not found' }) };
        }
        if (existing.rows[0].company_id !== context.companyId) {
            return { statusCode: 403, body: JSON.stringify({ error: 'Forbidden' }) };
        }

        const result = await sql`
            UPDATE trimmer_profiles SET
                name = COALESCE(${name ?? null}, name),
                role = COALESCE(${role ?? null}, role),
                email = CASE WHEN ${email !== undefined} THEN ${email ?? null} ELSE email END,
                status = COALESCE(${status ?? null}, status),
                departments = CASE WHEN ${departments !== undefined} THEN ${departments ?? []} ELSE departments END
            WHERE id = ${profileId} AND company_id = ${context.companyId}
            RETURNING id, name, status, role, email, departments, user_id, invited_at, invite_status, created_at
        `;

        // If this profile is linked to a user, keep the users table in sync
        let row = result.rows[0];
        if (row?.user_id && (name || email !== undefined)) {
            await sql`
                UPDATE users SET
                    name = COALESCE(${name ?? null}, name),
                    email = COALESCE(${email ?? null}, email),
                    updated_at = NOW()
                WHERE id = ${row.user_id}
            `;
        }

        // §2.6 permission fields: stored on the profile, read scope mirrored to users.
        let permissionsApplied: boolean | undefined;
        if (parsedPerms.provided) {
            const applied = await applyProfilePermissions(profileId, context.companyId, parsedPerms.value);
            if (applied.applied) permissionsApplied = true;
            else if (applied.reason === 'migration_pending') {
                return {
                    statusCode: 503,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        error: 'Permission fields are not available until migration 074 has run',
                        code: 'MIGRATION_PENDING',
                    }),
                };
            }
        }
        row = (await reloadProfile(profileId, context.companyId)) ?? row;

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id: row.id,
                name: row.name,
                status: row.status,
                role: row.role,
                departments: row.departments || [],
                email: row.email || undefined,
                userId: row.user_id || undefined,
                invitedAt: row.invited_at || undefined,
                inviteStatus: row.invite_status || 'none',
                createdAt: row.created_at,
                ...profilePermissionFields(row),
                permissionsApplied,
            }),
        };
    } catch (error) {
        console.error('Error updating profile:', error);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to update team member' }),
        };
    }
};
