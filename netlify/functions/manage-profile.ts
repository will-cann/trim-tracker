import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, type AuthenticatedContext } from './utils/auth';
import { deleteAvatar, getAvatarVersion, putAvatar } from './utils/avatarStore';
import { avatarUrl } from './utils/photoUrls';
import { canEditCompanyName, parseProfilePatch } from './utils/profile';
import { canOpen, type HomeWidgetLayout, type WorkPreferences } from '../../shared/workspace';
import { mergeWorkPreferences, splitWorkPreferences } from '../../shared/homeWidgets';

/**
 * Settings → Profile: what the signed-in person shows as inside NeuroCann.
 *
 *   GET    → { profile }
 *   PATCH  { displayName?, title?, companyName?, avatar?, workPreferences?, homeWidgets? } → { profile }
 *          displayName / title: string, or null to clear.
 *          companyName: director/admin only; renames companies.name.
 *          avatar: { mediaType, data (base64), width?, height? } to replace
 *                  the picture (downsized client-side to ≤ 512 px), or null
 *                  to remove it.
 *          homeWidgets: [{ id, size }] to save the AI home layout, or null to
 *                  return to the focus default. Shares the work_preferences
 *                  column with the workspace choice (shared/homeWidgets.ts).
 *
 * Auth0 stays the identity source (users.name / users.email mirror it on
 * every sign-in); displayName and the picture override it when set. The
 * picture bytes are read back through user-avatar via the signed URL in
 * `profile.avatarUrl`.
 *
 * Before migration 076 the profile columns don't exist; then the GET still
 * answers (name, email, role, company) with `editable: false` so the section
 * can say so instead of erroring.
 */

export interface ProfilePayload {
    userId: string;
    email: string;
    /** Name as Auth0 reports it (fallback when displayName is unset). */
    name: string | null;
    displayName: string | null;
    title: string | null;
    /** Signed, expiring URL of the stored picture; null when none (client falls back to Auth0's). */
    avatarUrl: string | null;
    role: string;
    departments: string[];
    /** Missing before 077; null for a new member who hasn't made a choice yet. */
    workPreferences?: WorkPreferences | null;
    /** Missing before 077; null until the person customizes their home. */
    homeWidgets?: HomeWidgetLayout | null;
    company: { id: string; name: string };
    canEditCompany: boolean;
    /** False until migration 076 has run on this database. */
    editable: boolean;
}

const isMissingSchema = (err: unknown) => {
    const code = (err as { code?: string } | null)?.code;
    return code === '42703' || code === '42P01';
};

async function loadProfile(ctx: AuthenticatedContext): Promise<ProfilePayload | null> {
    try {
        const { rows } = await sql`
            SELECT u.id, u.email, u.name, u.display_name, u.title, u.role, c.id AS company_id, c.name AS company_name,
                   to_jsonb(u) ? 'work_preferences' AS has_preferences_column,
                   to_jsonb(u) -> 'work_preferences' AS work_preferences
            FROM users u JOIN companies c ON c.id = u.company_id
            WHERE u.id = ${ctx.userId}::uuid AND u.company_id = ${ctx.companyId}
        `;
        const row = rows[0];
        if (!row) return null;
        const version = await getAvatarVersion(ctx.companyId, ctx.userId);
        return {
            userId: String(row.id),
            email: String(row.email),
            name: row.name ? String(row.name) : null,
            displayName: row.display_name ? String(row.display_name) : null,
            title: row.title ? String(row.title) : null,
            avatarUrl: version === null ? null : avatarUrl(String(row.id), version),
            role: String(row.role),
            departments: ctx.departments,
            ...(row.has_preferences_column ? splitWorkPreferences(row.work_preferences) : {}),
            company: { id: String(row.company_id), name: String(row.company_name) },
            canEditCompany: canEditCompanyName(ctx.role),
            editable: true,
        };
    } catch (err) {
        if (!isMissingSchema(err)) throw err;
    }
    const { rows } = await sql`
        SELECT u.id, u.email, u.name, u.role, c.id AS company_id, c.name AS company_name
        FROM users u JOIN companies c ON c.id = u.company_id
        WHERE u.id = ${ctx.userId}::uuid AND u.company_id = ${ctx.companyId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
        userId: String(row.id),
        email: String(row.email),
        name: row.name ? String(row.name) : null,
        displayName: null,
        title: null,
        avatarUrl: null,
        role: String(row.role),
        departments: ctx.departments,
        company: { id: String(row.company_id), name: String(row.company_name) },
        canEditCompany: canEditCompanyName(ctx.role),
        editable: false,
    };
}

export const handler: Handler = async (event) => {
    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) return json(401, { error: 'Unauthorized' });

        if (event.httpMethod === 'GET') {
            const profile = await loadProfile(context);
            if (!profile) return json(404, { error: 'User not found.' });
            return json(200, { profile });
        }

        if (event.httpMethod === 'PATCH') {
            let body: unknown;
            try {
                body = JSON.parse(event.body || '{}');
            } catch {
                return json(400, { error: 'Invalid JSON body.' });
            }
            const parsed = parseProfilePatch(body, { canEditCompany: canEditCompanyName(context.role) });
            if (!parsed.ok) return json(parsed.status, { error: parsed.error });
            const { patch } = parsed;

            if (patch.workPreferences !== undefined || patch.homeWidgets !== undefined) {
                const prefs = patch.workPreferences;
                if (prefs && prefs !== 'skipped' && !canOpen(prefs.home, context)) {
                    return json(403, { error: 'That workspace is no longer available. Choose another shortcut.' });
                }
                // Workspace choice and home layout share one jsonb column; write the
                // merge of both so saving one never drops the other.
                const { rows } = await sql`
                    SELECT to_jsonb(u) -> 'work_preferences' AS work_preferences FROM users u
                    WHERE u.id = ${context.userId}::uuid AND u.company_id = ${context.companyId}
                `;
                const next = mergeWorkPreferences(rows[0]?.work_preferences ?? null, { workPreferences: prefs, homeWidgets: patch.homeWidgets });
                await sql`
                    UPDATE users SET work_preferences = ${JSON.stringify(next)}::jsonb, updated_at = NOW()
                    WHERE id = ${context.userId}::uuid AND company_id = ${context.companyId}
                `;
            }

            if (patch.displayName !== undefined || patch.title !== undefined) {
                await sql`
                    UPDATE users SET
                        display_name = CASE WHEN ${patch.displayName !== undefined} THEN ${patch.displayName ?? null} ELSE display_name END,
                        title = CASE WHEN ${patch.title !== undefined} THEN ${patch.title ?? null} ELSE title END,
                        updated_at = NOW()
                    WHERE id = ${context.userId}::uuid AND company_id = ${context.companyId}
                `;
                if (patch.displayName !== undefined) {
                    // The roster (trimmer_profiles) is what Team and sessions show; keep it
                    // on the chosen name, falling back to Auth0's when cleared.
                    await sql`
                        UPDATE trimmer_profiles tp SET
                            name = COALESCE(${patch.displayName ?? null}, u.name, tp.name)
                        FROM users u
                        WHERE u.id = tp.user_id AND tp.user_id = ${context.userId}::uuid AND tp.company_id = ${context.companyId}
                    `;
                }
            }

            if (patch.companyName !== undefined) {
                await sql`
                    UPDATE companies SET name = ${patch.companyName}, updated_at = NOW()
                    WHERE id = ${context.companyId}
                `;
            }

            if (patch.avatar === null) {
                await deleteAvatar(context.companyId, context.userId);
            } else if (patch.avatar) {
                await putAvatar(context.companyId, context.userId, patch.avatar);
            }

            const profile = await loadProfile(context);
            if (!profile) return json(404, { error: 'User not found.' });
            return json(200, { profile });
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (isMissingSchema(error)) {
            console.warn('manage-profile: profile columns missing (run migration 076):', msg);
            return json(503, { error: 'Profile editing is not available yet on this server (migration 076 pending).' });
        }
        console.error('Error in manage-profile:', msg);
        return json(500, { error: 'Failed to update profile', detail: msg });
    }
};

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
