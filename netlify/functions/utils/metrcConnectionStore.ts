import { sql } from './db';
import type { T3Mode } from '../../../shared/manifest/t3';
import type { MetrcConnectionScope, MetrcConnectionState } from '../../../shared/manifest/metrcConnection';

/**
 * Database access for `metrc_connections` (migrations 070 + 074). Kept
 * separate from the rules in metrcConnections.ts so handlers can be tested
 * with this module mocked and no database.
 *
 * Two kinds of row since migration 074, told apart by `scope`:
 *   company — the facility's shared key (one per company; drives the sync and
 *             the picker's reads). Unique on (company_id) WHERE scope='company'.
 *   user    — one person's own Metrc login / T3 key, used only when *they*
 *             write to Metrc. Unique on (company_id, user_id) WHERE scope='user'.
 */

export interface ConnectionLicense {
    licenseNumber: string;
    licenseName: string;
}

export interface ConnectionRow {
    id: string;
    company_id: string;
    scope: MetrcConnectionScope;
    /** Set on `scope = 'user'` rows; null on the company connection. */
    user_id: string | null;
    api_key_encrypted: string;
    api_key_hint: string;
    mode: T3Mode;
    status: MetrcConnectionState;
    metrc_username: string | null;
    metrc_hostname: string | null;
    has_t3plus: boolean | null;
    t3plus_tier: string | null;
    api_access_level: string | null;
    licenses: ConnectionLicense[];
    sync_licenses: string[] | null;
    /** True when T3 registered this login under NeuroCann's organisation (a seat we pay for); false for a pasted key. */
    t3_seat_registered: boolean;
    last_verified_at: string | null;
    last_synced_at: string | null;
    last_error: string | null;
    last_error_at: string | null;
    created_by: string | null;
    created_by_name: string | null;
    created_at: string;
    updated_at: string;
}

/** What T3's whoami + licences say about the login behind a key. */
export interface ConnectionIdentity {
    username: string | null;
    hostname: string | null;
    hasT3plus: boolean | null;
    tier: string | null;
    apiAccessLevel: string | null;
    licenses: ConnectionLicense[];
}

/** Which row: the company connection (default) or one person's own. */
export interface ConnectionSelector {
    scope?: MetrcConnectionScope;
    /** Required when scope is 'user'. */
    userId?: string;
}

const toRow = (r: any): ConnectionRow => ({
    ...r,
    scope: r.scope === 'user' ? 'user' : 'company',
    user_id: r.user_id ?? null,
    t3_seat_registered: r.t3_seat_registered === true,
    licenses: Array.isArray(r.licenses) ? r.licenses : [],
    sync_licenses: Array.isArray(r.sync_licenses) ? r.sync_licenses : null,
});

function selector(sel: ConnectionSelector = {}): { scope: MetrcConnectionScope; userId: string | null } {
    const scope = sel.scope ?? 'company';
    if (scope === 'user') {
        if (!sel.userId) throw new Error('A user-scoped Metrc connection needs a userId.');
        return { scope, userId: sel.userId };
    }
    return { scope, userId: null };
}

/**
 * Postgres 42P01 (undefined_table): migration 070 has not been applied on this
 * database yet. Reads treat that as "no connections" so a deploy that lands
 * before the migration cannot take the picker or the sync down; writes still
 * fail loudly.
 */
let warnedMissingTable = false;
const isMissingTable = (err: unknown) => (err as { code?: string } | null)?.code === '42P01';
function missingTable<T>(err: unknown, fallback: T): T {
    if (!isMissingTable(err)) throw err;
    if (!warnedMissingTable) {
        warnedMissingTable = true;
        console.warn('metrc_connections does not exist yet; run migrations/070_metrc_connections.sql. Treating as no self-serve connections.');
    }
    return fallback;
}

/**
 * Postgres 42703 (undefined_column): migration 074 (scope / user_id /
 * t3_seat_registered) has not run yet. Reads of the company connection fall
 * back to the 070 shape; personal connections simply do not exist yet.
 */
let warnedMissingColumns = false;
export const isMissingScopeColumns = (err: unknown) => (err as { code?: string } | null)?.code === '42703';
function warnMissingColumns() {
    if (warnedMissingColumns) return;
    warnedMissingColumns = true;
    console.warn('metrc_connections has no scope/user_id columns yet; run migrations/074_metrc_writer_seats_and_permissions.sql. Treating every connection as the company connection.');
}

export async function findConnection(companyId: string, sel: ConnectionSelector = {}): Promise<ConnectionRow | null> {
    const { scope, userId } = selector(sel);
    try {
        const { rows } = await sql`
            SELECT c.id, c.company_id, c.scope, c.user_id, c.api_key_encrypted, c.api_key_hint, c.mode, c.status,
                   c.metrc_username, c.metrc_hostname, c.has_t3plus, c.t3plus_tier, c.api_access_level,
                   c.licenses, c.sync_licenses, c.t3_seat_registered, c.last_verified_at, c.last_synced_at, c.last_error, c.last_error_at,
                   c.created_by, u.name AS created_by_name, c.created_at, c.updated_at
              FROM metrc_connections c
              LEFT JOIN users u ON u.id = c.created_by
             WHERE c.company_id = ${companyId}
               AND c.scope = ${scope}
               AND c.user_id IS NOT DISTINCT FROM ${userId}
        `;
        return rows[0] ? toRow(rows[0]) : null;
    } catch (err) {
        if (isMissingScopeColumns(err)) {
            warnMissingColumns();
            if (scope === 'user') return null;
            return findLegacyConnection(companyId);
        }
        return missingTable(err, null);
    }
}

/** The 070 shape: one row per company, no scope columns. */
async function findLegacyConnection(companyId: string): Promise<ConnectionRow | null> {
    try {
        const { rows } = await sql`
            SELECT c.id, c.company_id, c.api_key_encrypted, c.api_key_hint, c.mode, c.status,
                   c.metrc_username, c.metrc_hostname, c.has_t3plus, c.t3plus_tier, c.api_access_level,
                   c.licenses, c.sync_licenses, c.last_verified_at, c.last_synced_at, c.last_error, c.last_error_at,
                   c.created_by, u.name AS created_by_name, c.created_at, c.updated_at
              FROM metrc_connections c
              LEFT JOIN users u ON u.id = c.created_by
             WHERE c.company_id = ${companyId}
        `;
        return rows[0] ? toRow(rows[0]) : null;
    } catch (err) {
        return missingTable(err, null);
    }
}

/** Every personal (`scope = 'user'`) connection in a company, newest first. Empty before migration 074. */
export async function listUserConnections(companyId: string): Promise<ConnectionRow[]> {
    try {
        const { rows } = await sql`
            SELECT c.id, c.company_id, c.scope, c.user_id, c.api_key_encrypted, c.api_key_hint, c.mode, c.status,
                   c.metrc_username, c.metrc_hostname, c.has_t3plus, c.t3plus_tier, c.api_access_level,
                   c.licenses, c.sync_licenses, c.t3_seat_registered, c.last_verified_at, c.last_synced_at, c.last_error, c.last_error_at,
                   c.created_by, u.name AS created_by_name, c.created_at, c.updated_at
              FROM metrc_connections c
              LEFT JOIN users u ON u.id = c.created_by
             WHERE c.company_id = ${companyId} AND c.scope = 'user'
             ORDER BY c.created_at DESC
        `;
        return rows.map(toRow);
    } catch (err) {
        if (isMissingScopeColumns(err)) {
            warnMissingColumns();
            return [];
        }
        return missingTable(err, []);
    }
}

/** Companies whose scheduled sync should run: active *company* connections only (personal keys never sync). */
export async function activeConnectionCompanyIds(): Promise<string[]> {
    try {
        const { rows } = await sql`SELECT company_id FROM metrc_connections WHERE status = 'active' AND scope = 'company' ORDER BY created_at`;
        return rows.map((r: any) => String(r.company_id));
    } catch (err) {
        if (isMissingScopeColumns(err)) {
            warnMissingColumns();
            try {
                const { rows } = await sql`SELECT company_id FROM metrc_connections WHERE status = 'active' ORDER BY created_at`;
                return rows.map((r: any) => String(r.company_id));
            } catch (inner) {
                return missingTable(inner, []);
            }
        }
        return missingTable(err, []);
    }
}

export interface SaveConnectionInput {
    companyId: string;
    /** Defaults to the company connection. */
    scope?: MetrcConnectionScope;
    /** The owner of a `scope = 'user'` connection. */
    userId?: string | null;
    apiKeyEncrypted: string;
    apiKeyHint: string;
    mode: T3Mode;
    identity: ConnectionIdentity;
    createdBy: string | null;
    /** True when the key came from T3 registering the login under our organisation. */
    t3SeatRegistered?: boolean;
}

/**
 * Insert, or replace the key on an existing connection (rotation keeps mode,
 * status and licence choice). The conflict target is the partial unique index
 * for the row's scope (migration 074), so a company connection and each
 * person's own connection upsert independently.
 */
export async function saveConnection(input: SaveConnectionInput): Promise<ConnectionRow> {
    const { companyId, apiKeyEncrypted, apiKeyHint, mode, identity, createdBy } = input;
    const { scope, userId } = selector({ scope: input.scope, userId: input.userId ?? undefined });
    const seatRegistered = input.t3SeatRegistered === true;
    const licenses = JSON.stringify(identity.licenses);
    if (scope === 'user') {
        await sql`
            INSERT INTO metrc_connections (
                company_id, scope, user_id, api_key_encrypted, api_key_hint, mode, status,
                metrc_username, metrc_hostname, has_t3plus, t3plus_tier, api_access_level, licenses, t3_seat_registered,
                last_verified_at, last_error, last_error_at, created_by
            ) VALUES (
                ${companyId}, 'user', ${userId}, ${apiKeyEncrypted}, ${apiKeyHint}, ${mode}, 'active',
                ${identity.username}, ${identity.hostname}, ${identity.hasT3plus}, ${identity.tier}, ${identity.apiAccessLevel},
                ${licenses}::jsonb, ${seatRegistered},
                NOW(), NULL, NULL, ${createdBy}
            )
            ON CONFLICT (company_id, user_id) WHERE scope = 'user' DO UPDATE SET
                api_key_encrypted = EXCLUDED.api_key_encrypted,
                api_key_hint = EXCLUDED.api_key_hint,
                mode = EXCLUDED.mode,
                metrc_username = EXCLUDED.metrc_username,
                metrc_hostname = EXCLUDED.metrc_hostname,
                has_t3plus = EXCLUDED.has_t3plus,
                t3plus_tier = EXCLUDED.t3plus_tier,
                api_access_level = EXCLUDED.api_access_level,
                licenses = EXCLUDED.licenses,
                t3_seat_registered = EXCLUDED.t3_seat_registered,
                last_verified_at = NOW(),
                last_error = NULL,
                last_error_at = NULL,
                updated_at = NOW()
        `;
    } else {
        await sql`
            INSERT INTO metrc_connections (
                company_id, scope, user_id, api_key_encrypted, api_key_hint, mode, status,
                metrc_username, metrc_hostname, has_t3plus, t3plus_tier, api_access_level, licenses, t3_seat_registered,
                last_verified_at, last_error, last_error_at, created_by
            ) VALUES (
                ${companyId}, 'company', NULL, ${apiKeyEncrypted}, ${apiKeyHint}, ${mode}, 'active',
                ${identity.username}, ${identity.hostname}, ${identity.hasT3plus}, ${identity.tier}, ${identity.apiAccessLevel},
                ${licenses}::jsonb, ${seatRegistered},
                NOW(), NULL, NULL, ${createdBy}
            )
            ON CONFLICT (company_id) WHERE scope = 'company' DO UPDATE SET
                api_key_encrypted = EXCLUDED.api_key_encrypted,
                api_key_hint = EXCLUDED.api_key_hint,
                mode = EXCLUDED.mode,
                metrc_username = EXCLUDED.metrc_username,
                metrc_hostname = EXCLUDED.metrc_hostname,
                has_t3plus = EXCLUDED.has_t3plus,
                t3plus_tier = EXCLUDED.t3plus_tier,
                api_access_level = EXCLUDED.api_access_level,
                licenses = EXCLUDED.licenses,
                t3_seat_registered = EXCLUDED.t3_seat_registered,
                last_verified_at = NOW(),
                last_error = NULL,
                last_error_at = NULL,
                updated_at = NOW()
        `;
    }
    return (await findConnection(companyId, { scope, userId: userId ?? undefined }))!;
}

export async function recordVerification(companyId: string, identity: ConnectionIdentity, sel: ConnectionSelector = {}): Promise<void> {
    const { scope, userId } = selector(sel);
    await sql`
        UPDATE metrc_connections SET
            metrc_username = ${identity.username}, metrc_hostname = ${identity.hostname},
            has_t3plus = ${identity.hasT3plus}, t3plus_tier = ${identity.tier}, api_access_level = ${identity.apiAccessLevel},
            licenses = ${JSON.stringify(identity.licenses)}::jsonb,
            last_verified_at = NOW(), last_error = NULL, last_error_at = NULL, updated_at = NOW()
         WHERE company_id = ${companyId} AND scope = ${scope} AND user_id IS NOT DISTINCT FROM ${userId}
    `;
}

export async function recordConnectionError(companyId: string, message: string, sel: ConnectionSelector = {}): Promise<void> {
    const { scope, userId } = selector(sel);
    await sql`
        UPDATE metrc_connections SET last_error = ${message}, last_error_at = NOW(), updated_at = NOW()
         WHERE company_id = ${companyId} AND scope = ${scope} AND user_id IS NOT DISTINCT FROM ${userId}
    `;
}

/** Only the company connection syncs. */
export async function recordSynced(companyId: string): Promise<void> {
    await sql`UPDATE metrc_connections SET last_synced_at = NOW(), last_error = NULL, last_error_at = NULL, updated_at = NOW() WHERE company_id = ${companyId} AND scope = 'company'`;
}

export interface ConnectionPatch {
    mode?: T3Mode;
    status?: MetrcConnectionState;
    syncLicenses?: string[] | null;
}

export async function patchConnection(companyId: string, patch: ConnectionPatch, sel: ConnectionSelector = {}): Promise<void> {
    const { scope, userId } = selector(sel);
    if (patch.mode !== undefined) {
        await sql`UPDATE metrc_connections SET mode = ${patch.mode}, updated_at = NOW() WHERE company_id = ${companyId} AND scope = ${scope} AND user_id IS NOT DISTINCT FROM ${userId}`;
    }
    if (patch.status !== undefined) {
        await sql`UPDATE metrc_connections SET status = ${patch.status}, updated_at = NOW() WHERE company_id = ${companyId} AND scope = ${scope} AND user_id IS NOT DISTINCT FROM ${userId}`;
    }
    if (patch.syncLicenses !== undefined) {
        const value = patch.syncLicenses === null ? null : JSON.stringify(patch.syncLicenses);
        await sql`UPDATE metrc_connections SET sync_licenses = ${value}::jsonb, updated_at = NOW() WHERE company_id = ${companyId} AND scope = ${scope} AND user_id IS NOT DISTINCT FROM ${userId}`;
    }
}

export async function deleteConnection(companyId: string, sel: ConnectionSelector = {}): Promise<boolean> {
    const { scope, userId } = selector(sel);
    const { rows } = await sql`DELETE FROM metrc_connections WHERE company_id = ${companyId} AND scope = ${scope} AND user_id IS NOT DISTINCT FROM ${userId} RETURNING id`;
    return rows.length > 0;
}
