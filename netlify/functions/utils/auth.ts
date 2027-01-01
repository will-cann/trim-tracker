import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { PoolClient } from '@neondatabase/serverless';
import { pool, sql } from './db';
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

/**
 * Where a query runs: the Neon HTTP tag (one autocommitted statement per
 * call) or a pool client inside the provisioning transaction. The lookups
 * below probe for the 074 permission columns by letting the first select
 * fail with 42703; inside a transaction that error would poison everything
 * after it, so `attempt` wraps the probe in a savepoint on a client.
 */
interface Db {
    query(strings: TemplateStringsArray, ...values: unknown[]): ReturnType<typeof sql>;
    attempt<T>(fn: () => Promise<T>): Promise<T>;
}

const httpDb: Db = { query: sql, attempt: fn => fn() };

function clientDb(client: PoolClient): Db {
    let savepoints = 0;
    return {
        async query(strings, ...values) {
            const text = strings.reduce((acc, part, i) => (i === 0 ? part : `${acc}$${i}${part}`), '');
            const { rows } = await client.query(text, values);
            return { rows };
        },
        async attempt(fn) {
            const name = `probe_${++savepoints}`;
            await client.query(`SAVEPOINT ${name}`);
            try {
                const out = await fn();
                await client.query(`RELEASE SAVEPOINT ${name}`);
                return out;
            } catch (err) {
                await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
                throw err;
            }
        },
    };
}

/** `users` row by a predicate, with the 074 permission columns when they exist. */
async function findUserRow(by: { externalId: string } | { email: string }, db: Db = httpDb): Promise<UserContextRow | null> {
    try {
        const { rows } = await db.attempt(() => 'externalId' in by
            ? db.query`SELECT id, company_id, role, departments, license_scope, can_view_financials, metrc_write_seat FROM users WHERE external_id = ${by.externalId}`
            : db.query`SELECT id, company_id, role, departments, license_scope, can_view_financials, metrc_write_seat FROM users WHERE email = ${by.email}`);
        return (rows[0] as UserContextRow | undefined) ?? null;
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
    }
    const { rows } = 'externalId' in by
        ? await db.query`SELECT id, company_id, role, departments FROM users WHERE external_id = ${by.externalId}`
        : await db.query`SELECT id, company_id, role, departments FROM users WHERE email = ${by.email}`;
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
 * Also what `billing-status` runs when it finds no row: only the request that
 * created the company calls this (see `provisionUser`), but a status read
 * from the same page load can land between that commit and this call, so the
 * read provisions too. Both sides converge: the insert is ON CONFLICT DO
 * NOTHING and the starter grant is keyed `trial:<companyId>`. `deps` lets a
 * caller supply the ledger it already holds (tests swap in a fake).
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

/**
 * Seed default cultivation SOP presets for a brand-new company. Loaded lazily
 * so every function importing `auth.ts` doesn't pull in the SOP library unless
 * it actually creates a company. Fail-open: never blocks sign-in.
 */
async function provisionDefaultSops(companyId: string): Promise<void> {
    try {
        const { provisionDefaultSopsForNewCompany } = await import('./seedCultivationSops');
        await provisionDefaultSopsForNewCompany(companyId);
    } catch (err) {
        console.error(`[sops] could not load SOP seeder for company=${companyId}:`, err instanceof Error ? err.message : err);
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

        const { context, newCompanyId } = await provisionUser(auth0User.sub, email, name);
        if (newCompanyId) {
            await provisionTrialForNewCompany(newCompanyId, email);
            await provisionDefaultSops(newCompanyId);
        }
        return context;
    } catch (error) {
        console.error('Error resolving user context:', error);
        return null;
    }
}

/**
 * Namespace for the advisory lock below (the first `int4` of the two-key
 * form), so it can never collide with a lock some other feature takes.
 */
export const PROVISION_LOCK_NAMESPACE = 7_211_001;

/**
 * Create (or find) the `users` row for a first login, serialised per email.
 *
 * A brand-new sign-up's browser fires several authenticated requests at once
 * and every function invocation resolves its own context, so without this
 * each of them found no user and created its own company. The work runs in
 * one transaction on a pool client that first takes
 * `pg_advisory_xact_lock(PROVISION_LOCK_NAMESPACE, hashtext(lower(email)))`:
 * the first request provisions and commits; the rest block on the lock, then
 * re-run the lookups under it and find the committed row. Keyed on the email
 * rather than the Auth0 sub so two identities for one mailbox (say, a social
 * login racing a password login) also resolve to one account. The lock is
 * released with the transaction, so nothing is held across the billing
 * provisioning that follows a new company.
 *
 * Returns the context plus the id of the company this call created, if any,
 * so only the request that won the race opens the trial billing row.
 */
async function provisionUser(externalId: string, email: string, name: string): Promise<{ context: AuthenticatedContext; newCompanyId: string | null }> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1, hashtext($2))', [PROVISION_LOCK_NAMESPACE, email.toLowerCase()]);
        const db = clientDb(client);

        // Re-check under the lock: a concurrent request may have provisioned while we waited.
        const bySub = await findUserRow({ externalId }, db);
        if (bySub) {
            await client.query('COMMIT');
            return { context: contextFromRow(bySub), newCompanyId: null };
        }

        // A user with this email already exists: link the Auth0 sub to that account.
        const existingByEmail = await findUserRow({ email }, db);
        if (existingByEmail) {
            await db.query`UPDATE users SET external_id = ${externalId} WHERE id = ${existingByEmail.id}`;
            await client.query('COMMIT');
            return { context: contextFromRow(existingByEmail), newCompanyId: null };
        }

        // Pre-registered as a team member (invited via trimmer_profiles): join that company.
        const profile = await findInvitedProfile(email, db);
        if (profile) {
            const profileDepts = profile.departments || [];
            const { rows: [newUser] } = await db.query`
                INSERT INTO users (id, company_id, external_id, email, name, role, departments)
                VALUES (gen_random_uuid(), ${profile.company_id}, ${externalId}, ${email}, ${name || profile.profile_name}, ${profile.role}, ${profileDepts})
                RETURNING id, company_id, role, departments
            `;
            await db.query`UPDATE trimmer_profiles SET user_id = ${newUser.id} WHERE id = ${profile.profile_id}`;
            const permissions = await copyProfilePermissions(newUser.id, profile, db);
            await client.query('COMMIT');
            console.log(`Linked invited user ${email} to company ${profile.company_id} as ${profile.role}`);
            return { context: contextFromRow({ ...(newUser as UserContextRow), ...permissions }), newCompanyId: null };
        }

        // No invite found: new company with this person as its admin.
        const { rows: [newCompany] } = await db.query`
            INSERT INTO companies (id, name) VALUES (gen_random_uuid(), ${name || 'My Company'})
            RETURNING id
        `;
        const { rows: [newUser] } = await db.query`
            INSERT INTO users (id, company_id, external_id, email, name, role)
            VALUES (gen_random_uuid(), ${newCompany.id}, ${externalId}, ${email}, ${name}, 'admin')
            RETURNING id, company_id, role
        `;
        // Auto-create a trimmer_profile so the admin appears in the team roster
        await db.query`
            INSERT INTO trimmer_profiles (id, company_id, name, status, role, email, user_id, invite_status)
            VALUES (gen_random_uuid(), ${newCompany.id}, ${name}, 'active', 'admin', ${email}, ${newUser.id}, 'accepted')
        `;
        await client.query('COMMIT');
        return {
            context: { userId: newUser.id, companyId: newUser.company_id, role: newUser.role, departments: [] },
            newCompanyId: newCompany.id,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
    } finally {
        client.release();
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
async function findInvitedProfile(email: string, db: Db = httpDb): Promise<InvitedProfileRow | null> {
    try {
        const { rows } = await db.attempt(() => db.query`
            SELECT tp.id AS profile_id, tp.company_id, tp.role, tp.name AS profile_name, tp.departments,
                   tp.license_scope, tp.can_view_financials, tp.metrc_write_seat_requested
            FROM trimmer_profiles tp
            WHERE LOWER(tp.email) = LOWER(${email})
              AND tp.user_id IS NULL
            LIMIT 1
        `);
        return (rows[0] as InvitedProfileRow | undefined) ?? null;
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
    }
    const { rows } = await db.query`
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
async function copyProfilePermissions(userId: string, profile: InvitedProfileRow, db: Db = httpDb): Promise<Pick<UserContextRow, 'license_scope' | 'can_view_financials' | 'metrc_write_seat'>> {
    if (!('can_view_financials' in profile)) return {};
    const licenseScope = Array.isArray(profile.license_scope) && profile.license_scope.length ? profile.license_scope : null;
    const canViewFinancials = profile.can_view_financials === true;
    try {
        await db.attempt(() => db.query`
            UPDATE users
            SET license_scope = ${licenseScope}, can_view_financials = ${canViewFinancials}
            WHERE id = ${userId}
        `);
        if (profile.metrc_write_seat_requested) {
            console.log(`[billing] invited user ${userId} joined with a Metrc Writer seat requested; a director assigns it in Settings → Team`);
        }
        return { license_scope: licenseScope, can_view_financials: canViewFinancials, metrc_write_seat: false };
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
        return {};
    }
}
