import { createRemoteJWKSet, jwtVerify } from 'jose';
import { sql } from './db';
import type { BillingAccountRow } from './billingStore';
import type { GrantCreditsFn } from '../../../shared/billing/types';

const AUTH0_DOMAIN = process.env.AUTH0_DOMAIN;
const AUTH0_AUDIENCE = process.env.AUTH0_AUDIENCE;

// Lazy-init JWKS to avoid crashing at module load when AUTH0_DOMAIN is not set
let _jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function getJWKS() {
    if (!_jwks) {
        if (!AUTH0_DOMAIN) throw new Error('AUTH0_DOMAIN not set');
        _jwks = createRemoteJWKSet(new URL(`https://${AUTH0_DOMAIN}/.well-known/jwks.json`));
    }
    return _jwks;
}

export interface Auth0User {
    sub: string;
    email?: string;
    [key: string]: any;
}

export type Role = 'admin' | 'director' | 'department_manager' | 'technician';
export type Department = 'cultivation' | 'extraction' | 'post_harvest' | 'trim' | 'procurement' | 'lab' | 'compliance';

export interface AuthenticatedContext {
    userId: string;
    companyId: string;
    role: Role;
    departments: Department[];
    /** Licence numbers this user may read (`null` = all). Present once migration 074 has run. */
    licenseScope?: string[] | null;
    canViewFinancials?: boolean;
    /** Holds a paid Metrc Writer seat (users.metrc_write_seat). */
    metrcWriteSeat?: boolean;
}

/** Row shape the user lookups below return (permission columns arrive with migration 074). */
interface UserContextRow {
    id: string;
    company_id: string;
    role: Role;
    departments: Department[] | null;
    license_scope?: string[] | null;
    can_view_financials?: boolean | null;
    metrc_write_seat?: boolean | null;
}

function contextFromRow(row: UserContextRow): AuthenticatedContext {
    const ctx: AuthenticatedContext = {
        userId: row.id,
        companyId: row.company_id,
        role: row.role,
        departments: row.departments || [],
    };
    if ('can_view_financials' in row) {
        ctx.licenseScope = Array.isArray(row.license_scope) && row.license_scope.length ? row.license_scope : null;
        ctx.canViewFinancials = row.can_view_financials === true;
        ctx.metrcWriteSeat = row.metrc_write_seat === true;
    }
    return ctx;
}

const isUndefinedColumn = (err: unknown) => (err as { code?: string } | null)?.code === '42703';

/** `users` row by a predicate, with the 074 permission columns when they exist. */
async function findUserRow(by: { externalId: string } | { email: string }): Promise<UserContextRow | null> {
    const withPermissions = 'externalId' in by
        ? sql`SELECT id, company_id, role, departments, license_scope, can_view_financials, metrc_write_seat FROM users WHERE external_id = ${by.externalId}`
        : sql`SELECT id, company_id, role, departments, license_scope, can_view_financials, metrc_write_seat FROM users WHERE email = ${by.email}`;
    try {
        const { rows } = await withPermissions;
        return (rows[0] as UserContextRow | undefined) ?? null;
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
    }
    const { rows } = 'externalId' in by
        ? await sql`SELECT id, company_id, role, departments FROM users WHERE external_id = ${by.externalId}`
        : await sql`SELECT id, company_id, role, departments FROM users WHERE email = ${by.email}`;
    return (rows[0] as UserContextRow | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Trial provisioning (self-serve billing)
// ---------------------------------------------------------------------------

/** Throwaway mailbox providers that never earn the 500 starter credits. Extend with BILLING_DISPOSABLE_DOMAINS. */
const DISPOSABLE_EMAIL_DOMAINS = new Set([
    'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'sharklasers.com', '10minutemail.com', '10minutemail.net',
    'tempmail.com', 'temp-mail.org', 'temp-mail.io', 'yopmail.com', 'yopmail.fr', 'trashmail.com', 'trashmail.me', 'getnada.com',
    'dispostable.com', 'fakeinbox.com', 'maildrop.cc', 'mintemail.com', 'mohmal.com', 'throwawaymail.com', 'tempr.email',
    'emailondeck.com', 'burnermail.io', 'mailnesia.com', 'spamgourmet.com', 'tmpmail.net', 'tmpmail.org', 'mail-temp.com',
]);

export function isDisposableEmail(email: string | undefined | null, env: NodeJS.ProcessEnv = process.env): boolean {
    const domain = (email || '').split('@')[1]?.trim().toLowerCase();
    if (!domain) return false;
    if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
    return (env.BILLING_DISPOSABLE_DOMAINS || '').split(',').map(d => d.trim().toLowerCase()).filter(Boolean).includes(domain);
}

/**
 * Give a brand-new company its trialing billing row (plan §9.2) with the 500
 * starter credits. Sign-up does not verify email addresses, so the only
 * abuse guard is the disposable-domain list: those rows are still created as
 * `trialing`, with the withholding recorded on the row and logged. Never
 * fails sign-in: a billing hiccup (for example the tables not migrated yet)
 * is logged (and `null` returned) and the user continues as a company with
 * no billing row, which the gates treat as grandfathered.
 *
 * Also what `billing-status` runs when it finds no row: the first status read
 * of a fresh sign-up races this call (every function invocation resolves its
 * own context, and the browser fires several at once), so the read provisions
 * too. Both sides converge: the insert is ON CONFLICT DO NOTHING and the
 * starter grant is keyed `trial:<companyId>`. `deps` lets a caller supply the
 * ledger it already holds (tests swap in a fake).
 */
export async function provisionTrialForNewCompany(
    companyId: string,
    email: string | null,
    deps?: { grantCredits: GrantCreditsFn },
): Promise<BillingAccountRow | null> {
    const withholdStarterCredits = isDisposableEmail(email) ? 'disposable_email' : null;
    if (withholdStarterCredits) {
        console.log(`[billing] trial credits withheld for company=${companyId}: disposable email domain`);
    }
    try {
        // Loaded lazily: every function imports auth.ts, and only the new-company path needs billing + the ledger.
        const [{ ensureBillingAccount }, ledger] = await Promise.all([import('./billing'), deps ?? import('./aiCredits')]);
        return await ensureBillingAccount(companyId, { billingEmail: email, withholdStarterCredits }, { grantCredits: ledger.grantCredits });
    } catch (err) {
        console.error(`[billing] could not provision billing account for company=${companyId}:`, err instanceof Error ? err.message : err);
        return null;
    }
}

const ROLE_LEVEL: Record<Role, number> = {
    admin: 50,
    director: 40,
    department_manager: 30,
    technician: 10,
};

/**
 * Check if a user's role meets the minimum required level,
 * and optionally that they belong to a required department.
 * Admin and director bypass department checks.
 * Returns null if authorized, or an HTTP response object if not.
 */
export function authorize(context: AuthenticatedContext, minRole: Role, requiredDept?: Department) {
    const userLevel = ROLE_LEVEL[context.role] ?? 0;
    const requiredLevel = ROLE_LEVEL[minRole];
    if (userLevel < requiredLevel) {
        return {
            statusCode: 403,
            body: JSON.stringify({ error: 'Forbidden: insufficient permissions' }),
        };
    }
    // Admin and director bypass department checks
    if (requiredDept && context.role !== 'admin' && context.role !== 'director') {
        if (!context.departments.includes(requiredDept)) {
            return {
                statusCode: 403,
                body: JSON.stringify({ error: 'Forbidden: insufficient department permissions' }),
            };
        }
    }
    return null;
}

/**
 * Verify an Auth0 access token. By default the token must be minted for the
 * app API (AUTH0_AUDIENCE); callers that accept additional audiences (e.g. the
 * MCP resource URL that OAuth clients like ChatGPT request via RFC 8707) can
 * pass them in `extraAudiences`.
 */
export async function verifyToken(authHeader?: string, extraAudiences: string[] = []): Promise<Auth0User | null> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return null;
    }

    const token = authHeader.split(' ')[1];

    try {
        const audiences = [AUTH0_AUDIENCE, ...extraAudiences].filter((a): a is string => !!a);
        const { payload } = await jwtVerify(token, getJWKS(), {
            issuer: `https://${AUTH0_DOMAIN}/`,
            audience: audiences.length === 1 ? audiences[0] : audiences,
        });

        return payload as unknown as Auth0User;
    } catch (error) {
        console.error('JWT Verification failed:', error);
        return null;
    }
}

/**
 * Identity used when DEV_BYPASS_AUTH=true. Defaults to the seed admin from
 * migrations/seed_dev_data.sql; DEV_BYPASS_COMPANY_ID / DEV_BYPASS_USER_ID
 * point it at another company (e.g. a Metrc-synced facility on the dev branch).
 */
export const DEV_BYPASS_CONTEXT: AuthenticatedContext = {
    userId: process.env.DEV_BYPASS_USER_ID || 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    companyId: process.env.DEV_BYPASS_COMPANY_ID || '11111111-1111-1111-1111-111111111111',
    role: 'admin',
    departments: [],
};

export async function resolveContext(authHeader?: string): Promise<AuthenticatedContext | null> {
    // Dev bypass — skip JWT verification and return seed user context
    if (process.env.DEV_BYPASS_AUTH === 'true') {
        return DEV_BYPASS_CONTEXT;
    }

    const auth0User = await verifyToken(authHeader);
    if (!auth0User) return null;

    return contextForAuth0User(auth0User);
}

/**
 * Map a verified Auth0 identity to our user/company, auto-provisioning on
 * first login (new company + admin, or joining the company that invited them).
 */
export async function contextForAuth0User(auth0User: Auth0User): Promise<AuthenticatedContext | null> {
    try {
        // Look up existing user by Auth0 sub
        const existing = await findUserRow({ externalId: auth0User.sub });
        if (existing) return contextFromRow(existing);

        // Auto-provision on first login.
        // Auth0 access tokens don't include `email` by default — a Post-Login
        // Action injects it as a namespaced custom claim.
        const claimedEmail = (auth0User.email
            || auth0User['https://trimtracker.com/email']
            || auth0User['https://neurocann.app/email']) as string | undefined;

        if (!claimedEmail) {
            console.error(`Refusing to auto-provision user for ${auth0User.sub}: no email claim on access token. Check the Auth0 Post-Login Action that sets the email custom claim.`);
            return null;
        }

        console.log(`Auto-provisioning user for external_id ${auth0User.sub}`);
        const email = claimedEmail;
        const name = (auth0User.name || auth0User.nickname || email.split('@')[0]) as string;

        // Check if a user with this email already exists (link Auth0 sub to existing account)
        const existingByEmail = await findUserRow({ email });
        if (existingByEmail) {
            await sql`
                UPDATE users SET external_id = ${auth0User.sub} WHERE id = ${existingByEmail.id}
            `;
            return contextFromRow(existingByEmail);
        }

        // Check if this email was pre-registered as a team member (invited via trimmer_profiles)
        const profile = await findInvitedProfile(email);

        if (profile) {
            const profileDepts = profile.departments || [];
            // Create user in the invited company with the assigned role and departments
            const { rows: [newUser] } = await sql`
                INSERT INTO users (id, company_id, external_id, email, name, role, departments)
                VALUES (gen_random_uuid(), ${profile.company_id}, ${auth0User.sub}, ${email}, ${name || profile.profile_name}, ${profile.role}, ${profileDepts})
                RETURNING id, company_id, role, departments
            `;
            // Link the profile to the new user
            await sql`
                UPDATE trimmer_profiles SET user_id = ${newUser.id} WHERE id = ${profile.profile_id}
            `;
            const permissions = await copyProfilePermissions(newUser.id, profile);
            console.log(`Linked invited user ${email} to company ${profile.company_id} as ${profile.role}`);
            return contextFromRow({ ...newUser, ...permissions });
        }

        // No invite found — create new company and user as admin
        const { rows: [newCompany] } = await sql`
            INSERT INTO companies (id, name) VALUES (gen_random_uuid(), ${name || 'My Company'})
            RETURNING id
        `;

        const { rows: [newUser] } = await sql`
            INSERT INTO users (id, company_id, external_id, email, name, role)
            VALUES (gen_random_uuid(), ${newCompany.id}, ${auth0User.sub}, ${email}, ${name}, 'admin')
            RETURNING id, company_id, role
        `;

        // Auto-create a trimmer_profile so the admin appears in the team roster
        await sql`
            INSERT INTO trimmer_profiles (id, company_id, name, status, role, email, user_id, invite_status)
            VALUES (gen_random_uuid(), ${newCompany.id}, ${name}, 'active', 'admin', ${email}, ${newUser.id}, 'accepted')
        `;

        await provisionTrialForNewCompany(newCompany.id, email);

        return {
            userId: newUser.id,
            companyId: newUser.company_id,
            role: newUser.role,
            departments: [],
        };
    } catch (error) {
        console.error('Error resolving user context:', error);
        return null;
    }
}

interface InvitedProfileRow {
    profile_id: string;
    company_id: string;
    role: Role;
    profile_name: string | null;
    departments: Department[] | null;
    license_scope?: string[] | null;
    can_view_financials?: boolean | null;
    metrc_write_seat_requested?: boolean | null;
}

/** The pending invite for `email`, with the 074 permission columns when they exist. */
async function findInvitedProfile(email: string): Promise<InvitedProfileRow | null> {
    try {
        const { rows } = await sql`
            SELECT tp.id AS profile_id, tp.company_id, tp.role, tp.name AS profile_name, tp.departments,
                   tp.license_scope, tp.can_view_financials, tp.metrc_write_seat_requested
            FROM trimmer_profiles tp
            WHERE LOWER(tp.email) = LOWER(${email})
              AND tp.user_id IS NULL
            LIMIT 1
        `;
        return (rows[0] as InvitedProfileRow | undefined) ?? null;
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
    }
    const { rows } = await sql`
        SELECT tp.id AS profile_id, tp.company_id, tp.role, tp.name AS profile_name, tp.departments
        FROM trimmer_profiles tp
        WHERE LOWER(tp.email) = LOWER(${email})
          AND tp.user_id IS NULL
        LIMIT 1
    `;
    return (rows[0] as InvitedProfileRow | undefined) ?? null;
}

/**
 * Invite acceptance: the director set licence scope / financial visibility
 * (and maybe asked for a Metrc Writer seat) on the profile before the person
 * ever signed in. Mirror the first two onto the new users row the way
 * teamInvite.applyProfilePermissions does for already-linked users. The paid
 * seat itself is never copied: only billing-metrc-seats may set it.
 */
async function copyProfilePermissions(userId: string, profile: InvitedProfileRow): Promise<Pick<UserContextRow, 'license_scope' | 'can_view_financials' | 'metrc_write_seat'>> {
    if (!('can_view_financials' in profile)) return {};
    const licenseScope = Array.isArray(profile.license_scope) && profile.license_scope.length ? profile.license_scope : null;
    const canViewFinancials = profile.can_view_financials === true;
    try {
        await sql`
            UPDATE users
            SET license_scope = ${licenseScope}, can_view_financials = ${canViewFinancials}
            WHERE id = ${userId}
        `;
        if (profile.metrc_write_seat_requested) {
            console.log(`[billing] invited user ${userId} joined with a Metrc Writer seat requested; a director assigns it in Settings → Team`);
        }
        return { license_scope: licenseScope, can_view_financials: canViewFinancials, metrc_write_seat: false };
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
        return {};
    }
}
