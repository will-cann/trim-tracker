import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, authorize } from './utils/auth';
import { inviteTeamMember, parseProfilePermissions } from './utils/teamInvite';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const denied = authorize(context, 'director');
        if (denied) return denied;

        const body = JSON.parse(event.body || '{}');
        const { profileId, email } = body;

        if (!profileId && !email) {
            return { statusCode: 400, body: JSON.stringify({ error: 'profileId or email is required' }) };
        }

        // Optional §2.6 fields (licenseScope, canViewFinancials, metrcWriteSeatRequested)
        // stamped on the profile so the accepted account inherits them.
        const parsedPerms = parseProfilePermissions(body);
        if (!parsedPerms.ok) {
            return { statusCode: 400, body: JSON.stringify({ error: parsedPerms.error }) };
        }

        // Look up the profile
        const { rows } = profileId
            ? await sql`
                SELECT id, name, email, user_id FROM trimmer_profiles
                WHERE id = ${profileId} AND company_id = ${context.companyId}
              `
            : await sql`
                SELECT id, name, email, user_id FROM trimmer_profiles
                WHERE LOWER(email) = LOWER(${email}) AND company_id = ${context.companyId}
              `;

        if (rows.length === 0) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Team member not found' }) };
        }

        const profile = rows[0];

        if (!profile.email) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Team member has no email address. Update their profile first.' }) };
        }

        if (profile.user_id) {
            return { statusCode: 400, body: JSON.stringify({ error: 'This team member has already accepted their invitation.' }) };
        }

        const result = await inviteTeamMember({
            email: profile.email,
            name: profile.name,
            companyId: context.companyId,
            inviterUserId: context.userId,
            profileId: profile.id,
            permissions: parsedPerms.provided ? parsedPerms.value : undefined,
        });

        if (!result.success) {
            return {
                statusCode: 500,
                body: JSON.stringify({ error: result.error || 'Failed to send invitation' }),
            };
        }

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                success: true,
                email: profile.email,
                emailed: result.emailed,
                emailError: result.emailError,
                permissionsApplied: result.permissionsApplied,
            }),
        };
    } catch (error) {
        console.error('Error sending invitation:', error);
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to send invitation' }),
        };
    }
};
