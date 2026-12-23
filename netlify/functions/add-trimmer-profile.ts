import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, authorize } from './utils/auth';
import { inviteTeamMember, parseProfilePermissions, profilePermissionFields, type ProfilePermissionInput } from './utils/teamInvite';
import { isUndefinedColumn } from './utils/readScope';

/**
 * Insert with the §2.6 permission columns; before migration 074 (42703) fall
 * back to the legacy column list and report `permissionsApplied: false`.
 */
async function insertProfile(input: {
    companyId: string; name: string; role: string; email: string | null; departments: string[]; perms: ProfilePermissionInput;
}): Promise<{ row: any; permissionsApplied: boolean }> {
    const { perms } = input;
    try {
        const { rows } = await sql`
            INSERT INTO trimmer_profiles (company_id, name, status, role, email, departments, license_scope, can_view_financials, metrc_write_seat_requested)
            VALUES (
                ${input.companyId},
                ${input.name},
                'active',
                ${input.role},
                ${input.email},
                ${input.departments},
                ${perms.licenseScope ?? null}::text[],
                ${perms.canViewFinancials ?? false},
                ${perms.metrcWriteSeatRequested ?? false}
            )
            RETURNING id, name, status, role, email, departments, user_id, invited_at, invite_status, created_at,
                      license_scope, can_view_financials, metrc_write_seat_requested
        `;
        return { row: rows[0], permissionsApplied: true };
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
        console.warn('trimmer_profiles permission columns missing; run migrations/074_metrc_writer_seats_and_permissions.sql');
        const { rows } = await sql`
            INSERT INTO trimmer_profiles (company_id, name, status, role, email, departments)
            VALUES (
                ${input.companyId},
                ${input.name},
                'active',
                ${input.role},
                ${input.email},
                ${input.departments}
            )
            RETURNING id, name, status, role, email, departments, user_id, invited_at, invite_status, created_at
        `;
        return { row: rows[0], permissionsApplied: false };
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
        const { name, role, email, departments } = body;

        if (!name) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Name is required' }) };
        }

        const parsedPerms = parseProfilePermissions(body);
        if (!parsedPerms.ok) {
            return { statusCode: 400, body: JSON.stringify({ error: parsedPerms.error }) };
        }

        // Inviting users (with email) requires director+; adding roster-only profiles is open.
        // Financial access and seat requests are director+ whichever way the profile is added.
        if (email || parsedPerms.needsDirector) {
            const denied = authorize(context, 'director');
            if (denied) return denied;
        }

        const validRoles = ['admin', 'director', 'department_manager', 'technician'];
        const assignedRole = validRoles.includes(role) ? role : 'technician';

        const { row, permissionsApplied } = await insertProfile({
            companyId: context.companyId,
            name,
            role: assignedRole,
            email: email || null,
            departments: departments || [],
            perms: parsedPerms.value,
        });

        // Send Auth0 invitation if email was provided
        let invited = false;
        let inviteUrl: string | undefined;
        let inviteError: string | undefined;
        let emailed = false;
        let emailError: string | undefined;
        if (email) {
            const result = await inviteTeamMember({ email, name, companyId: context.companyId, inviterUserId: context.userId });
            invited = result.success;
            inviteUrl = result.inviteUrl;
            emailed = result.emailed;
            emailError = result.emailError;
            if (result.success) {
                await sql`
                    UPDATE trimmer_profiles
                    SET invited_at = NOW(), invite_status = 'pending'
                    WHERE id = ${row.id}
                `;
            } else {
                inviteError = result.error || 'Failed to send invitation';
                console.warn(`Profile created but invite failed for ${email}: ${inviteError}`);
            }
        }

        return {
            statusCode: 201,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id: row.id,
                name: row.name,
                status: row.status,
                role: row.role,
                departments: row.departments || [],
                email: row.email || undefined,
                userId: row.user_id || undefined,
                invitedAt: invited ? new Date().toISOString() : undefined,
                inviteStatus: invited ? 'pending' : 'none',
                createdAt: row.created_at,
                ...profilePermissionFields(row),
                permissionsApplied: parsedPerms.provided ? permissionsApplied : undefined,
                invited,
                inviteUrl,
                inviteError,
                emailed,
                emailError,
            }),
        };
    } catch (error) {
        console.error('Error adding trimmer profile:', error);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to add team member' }),
        };
    }
};
