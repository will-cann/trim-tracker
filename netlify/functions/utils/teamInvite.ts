import { sql } from './db';
import { sendInvitation } from './auth0mgmt';
import { sendInviteEmail } from './email';
import { isUndefinedColumn, normalizeLicenseScope } from './readScope';

export interface TeamInviteResult {
    success: boolean;
    error?: string;
    /** Auth0 "set your password" link, when one was created. */
    inviteUrl?: string;
    /** True when the link was emailed to the member. */
    emailed: boolean;
    emailError?: string;
    /** False when permission fields were given but migration 074 has not run. */
    permissionsApplied?: boolean;
}

/**
 * Per-member permission fields (plan §2.6). Stored on `trimmer_profiles` so
 * they survive until the invite is accepted; `license_scope` and
 * `can_view_financials` are mirrored onto the linked `users` row, which is what
 * `utils/readScope.ts` reads. The paid seat itself (`users.metrc_write_seat`) is
 * only ever toggled by `billing-metrc-seats`.
 */
export interface ProfilePermissionInput {
    licenseScope?: string[] | null;
    canViewFinancials?: boolean;
    metrcWriteSeatRequested?: boolean;
}

export const PROFILE_PERMISSION_KEYS = ['licenseScope', 'canViewFinancials', 'metrcWriteSeatRequested'] as const;

/** Fields only a director (or admin) may set. */
export const DIRECTOR_ONLY_PERMISSION_KEYS = ['canViewFinancials', 'metrcWriteSeatRequested'] as const;

export type ParsedProfilePermissions =
    | { ok: true; value: ProfilePermissionInput; provided: boolean; needsDirector: boolean }
    | { ok: false; error: string };

/** Validate the optional permission fields on a request body. */
export function parseProfilePermissions(body: Record<string, unknown> | null | undefined): ParsedProfilePermissions {
    const b = body ?? {};
    const value: ProfilePermissionInput = {};
    if ('licenseScope' in b && b.licenseScope !== undefined) {
        const raw = b.licenseScope;
        if (raw !== null && (!Array.isArray(raw) || raw.some((v) => typeof v !== 'string'))) {
            return { ok: false, error: 'licenseScope must be an array of licence numbers or null' };
        }
        value.licenseScope = normalizeLicenseScope(raw);
    }
    for (const key of DIRECTOR_ONLY_PERMISSION_KEYS) {
        if (key in b && b[key] !== undefined) {
            if (typeof b[key] !== 'boolean') return { ok: false, error: `${key} must be a boolean` };
            value[key] = b[key] as boolean;
        }
    }
    const provided = Object.keys(value).length > 0;
    const needsDirector = DIRECTOR_ONLY_PERMISSION_KEYS.some((k) => value[k] !== undefined);
    return { ok: true, value, provided, needsDirector };
}

/** Wire shape of the §2.6 fields from a joined trimmer_profiles + users row. */
export function profilePermissionFields(row: Record<string, unknown>) {
    return {
        licenseScope: normalizeLicenseScope(row.license_scope),
        canViewFinancials: row.can_view_financials === true,
        metrcWriteSeatRequested: row.metrc_write_seat_requested === true,
        metrcWriteSeat: row.metrc_write_seat === true,
        metrcSeatGrantedAt: (row.metrc_seat_granted_at as string | null | undefined) ?? null,
    };
}

export type ApplyPermissionsResult = { applied: true } | { applied: false; reason: 'nothing_to_apply' | 'migration_pending' };

/**
 * Persist permission fields on a profile and mirror the read-scope columns to
 * the linked user. Returns `migration_pending` (and logs) instead of throwing
 * when the columns do not exist yet (Postgres 42703).
 */
export async function applyProfilePermissions(
    profileId: string,
    companyId: string,
    perms: ProfilePermissionInput,
): Promise<ApplyPermissionsResult> {
    const setScope = perms.licenseScope !== undefined;
    const setFin = perms.canViewFinancials !== undefined;
    const setSeatReq = perms.metrcWriteSeatRequested !== undefined;
    if (!setScope && !setFin && !setSeatReq) return { applied: false, reason: 'nothing_to_apply' };
    const scope = perms.licenseScope ?? null;
    try {
        const { rows } = await sql`
            UPDATE trimmer_profiles SET
                license_scope = CASE WHEN ${setScope} THEN ${scope}::text[] ELSE license_scope END,
                can_view_financials = CASE WHEN ${setFin} THEN ${perms.canViewFinancials ?? false} ELSE can_view_financials END,
                metrc_write_seat_requested = CASE WHEN ${setSeatReq} THEN ${perms.metrcWriteSeatRequested ?? false} ELSE metrc_write_seat_requested END
            WHERE id = ${profileId} AND company_id = ${companyId}
            RETURNING user_id
        `;
        const userId = rows[0]?.user_id as string | null | undefined;
        if (userId && (setScope || setFin)) {
            await sql`
                UPDATE users SET
                    license_scope = CASE WHEN ${setScope} THEN ${scope}::text[] ELSE license_scope END,
                    can_view_financials = CASE WHEN ${setFin} THEN ${perms.canViewFinancials ?? false} ELSE can_view_financials END,
                    updated_at = NOW()
                WHERE id = ${userId} AND company_id = ${companyId}
            `;
        }
        return { applied: true };
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
        console.warn(`Permission fields for profile ${profileId} not saved: run migrations/074_metrc_writer_seats_and_permissions.sql`);
        return { applied: false, reason: 'migration_pending' };
    }
}

/**
 * Creates the member's Auth0 login (or a fresh set-password link for an
 * existing one) and emails the link from SENDGRID_FROM_EMAIL. The link is
 * also returned so the inviter can share it by hand if the email fails.
 * When `permissions` are given they are stored on the profile first so the
 * accepted account inherits them (auth.ts copies them to `users`).
 */
export async function inviteTeamMember(opts: {
    email: string;
    name?: string;
    companyId: string;
    inviterUserId: string;
    /** Profile to stamp `permissions` onto; required for them to apply. */
    profileId?: string;
    permissions?: ProfilePermissionInput;
}): Promise<TeamInviteResult> {
    let permissionsApplied: boolean | undefined;
    if (opts.permissions && opts.profileId) {
        const applied = await applyProfilePermissions(opts.profileId, opts.companyId, opts.permissions);
        if (applied.applied) permissionsApplied = true;
        else if (applied.reason === 'migration_pending') permissionsApplied = false;
    }
    const withPerms = <T extends TeamInviteResult>(r: T): T =>
        permissionsApplied === undefined ? r : { ...r, permissionsApplied };

    const appUrl = process.env.APP_PUBLIC_URL?.replace(/\/+$/, '') || undefined;
    // After setting the password, land on the site they were invited to.
    const result = await sendInvitation(opts.email, opts.name, appUrl);
    if (!result.success) return withPerms({ success: false, error: result.error, emailed: false });
    if (!result.inviteUrl) return withPerms({ success: true, emailed: false });

    let companyName: string | undefined;
    let inviterName: string | undefined;
    try {
        const { rows } = await sql`
            SELECT c.name AS company_name, u.name AS inviter_name
            FROM companies c
            LEFT JOIN users u ON u.id = ${opts.inviterUserId} AND u.company_id = c.id
            WHERE c.id = ${opts.companyId}
        `;
        companyName = displayCompanyName(rows[0]?.company_name);
        inviterName = rows[0]?.inviter_name || undefined;
    } catch (err) {
        console.warn('Invite email: could not look up company/inviter names', err);
    }

    const sent = await sendInviteEmail({
        to: opts.email,
        inviteUrl: result.inviteUrl,
        memberName: opts.name,
        inviterName,
        companyName,
        appUrl,
        // Deploys set up for the manifest picker (e.g. Proper) introduce it.
        pickerUrl: appUrl && process.env.VITE_MANIFEST_DEPLOY_NAME ? `${appUrl}/manifest` : undefined,
        replyTo: process.env.APP_CONTACT_EMAIL || undefined,
    });
    return withPerms({
        success: true,
        inviteUrl: result.inviteUrl,
        emailed: sent.success,
        emailError: sent.success ? undefined : sent.error,
    });
}

/**
 * Auto-provisioned companies are named after the first user ("My Company", an
 * email address). Prefer the deploy's name (e.g. "Proper Cannabis") over those.
 */
export function displayCompanyName(name: string | null | undefined): string | undefined {
    const deployName = process.env.VITE_MANIFEST_DEPLOY_NAME?.trim() || undefined;
    const n = name?.trim();
    if (!n || n === 'My Company' || n.includes('@')) return deployName;
    return n;
}
