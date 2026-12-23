/**
 * Per-request read scoping for the synced-data `get-*` endpoints.
 *
 *   const denied = requireRead(ctx, 'packages'); if (denied) return denied;
 *   const scope = await loadReadScope(ctx);
 *   … WHERE company_id = ${ctx.companyId}
 *       AND (${scope.licenseScope}::text[] IS NULL OR p.license_number = ANY(${scope.licenseScope}::text[]))
 *   return redactFinancials(rows, 'packages', scope.canViewFinancials);
 *
 * Department / entity rules live in shared/rbac/readMatrix.ts. The per-user
 * columns (`users.license_scope`, `users.can_view_financials`) arrive with
 * migration 074; until it runs, `loadReadScope` falls back to role defaults so
 * a deploy ahead of the migration keeps working.
 *
 * License columns by table (what `licenseScope` can filter on):
 *   - `license_number` (NOT NULL): packages, harvests, metrc_items, trim_entries
 *   - `license_number` (nullable): extraction_logs, harvest_bins, manifest_events
 *   - `metrc_license` (nullable; Metrc-synced rows only): plants, plant_batches, rooms, strains
 *   - none: manifest_sessions (`origin_licenses` JSONB array), plant_health_events
 * Rows whose license column is NULL (NeuroCann-native data) stay visible to a
 * scoped user; scoping only narrows licensed records.
 */
import type { AuthenticatedContext } from './auth';
import { sql } from './db';
import {
    canReadEntity,
    defaultCanViewFinancials,
    isPrivilegedRole,
    type SyncedEntity,
} from '../../../shared/rbac/readMatrix';

export interface ReadScope {
    /** Licence numbers the caller may see; `null` = every company licence. */
    licenseScope: string[] | null;
    canViewFinancials: boolean;
}

/** `RBAC_STRICT_READS=true` closes the legacy "zero departments = full read" rule. */
export function strictReadsEnabled(): boolean {
    return process.env.RBAC_STRICT_READS === 'true';
}

/** Postgres 42703 undefined_column — migration 074 has not been applied. */
export function isUndefinedColumn(err: unknown): boolean {
    return (err as { code?: string } | null)?.code === '42703';
}

let warnedMissingColumns = false;
function warnMissingColumnsOnce() {
    if (warnedMissingColumns) return;
    warnedMissingColumns = true;
    console.warn('users.license_scope / can_view_financials do not exist yet; run migrations/074_metrc_writer_seats_and_permissions.sql. Using role defaults for read scope.');
}

/** Exposed for tests. */
export function _resetReadScopeWarnings() {
    warnedMissingColumns = false;
}

export function normalizeLicenseScope(value: unknown): string[] | null {
    if (value == null) return null;
    let arr: unknown = value;
    if (typeof value === 'string') {
        // Defensive: a text[] can arrive as a Postgres array literal over some drivers.
        const trimmed = value.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            arr = trimmed.slice(1, -1).split(',').map((s) => s.replace(/^"|"$/g, ''));
        } else {
            try { arr = JSON.parse(trimmed); } catch { arr = [trimmed]; }
        }
    }
    if (!Array.isArray(arr)) return null;
    const out = arr.map((v) => String(v).trim()).filter(Boolean);
    return out.length ? out : null;
}

function defaultScope(ctx: AuthenticatedContext): ReadScope {
    return { licenseScope: null, canViewFinancials: defaultCanViewFinancials(ctx.role, ctx.departments) };
}

/**
 * One query on `users`. Admin / director are never licence-scoped and always
 * see financials, whatever the columns say (matches the matrix in brief §2.D).
 */
export async function loadReadScope(ctx: AuthenticatedContext): Promise<ReadScope> {
    const fallback = defaultScope(ctx);
    if (isPrivilegedRole(ctx.role)) return { licenseScope: null, canViewFinancials: true };
    // auth.ts already selected the columns (post-074) — no second query needed.
    if (ctx.canViewFinancials !== undefined) {
        return { licenseScope: normalizeLicenseScope(ctx.licenseScope), canViewFinancials: ctx.canViewFinancials };
    }
    try {
        const { rows } = await sql`
            SELECT license_scope, can_view_financials
            FROM users
            WHERE id = ${ctx.userId} AND company_id = ${ctx.companyId}
            LIMIT 1
        `;
        const row = rows[0] as { license_scope?: unknown; can_view_financials?: boolean | null } | undefined;
        if (!row) return fallback;
        return {
            licenseScope: normalizeLicenseScope(row.license_scope),
            canViewFinancials: row.can_view_financials == null ? fallback.canViewFinancials : row.can_view_financials === true,
        };
    } catch (err) {
        if (!isUndefinedColumn(err)) throw err;
        warnMissingColumnsOnce();
        return fallback;
    }
}

export interface DeniedResponse {
    statusCode: 403;
    headers: Record<string, string>;
    body: string;
}

/**
 * 403 when the caller's role + departments cannot read `entity`, else null.
 * Strictness comes from `RBAC_STRICT_READS` (see readMatrix `ReadMatrixOptions`).
 */
export function requireRead(ctx: AuthenticatedContext, entity: SyncedEntity): DeniedResponse | null {
    if (canReadEntity(ctx.role, ctx.departments, entity, { strict: strictReadsEnabled() })) return null;
    return {
        statusCode: 403,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            error: `Forbidden: your department cannot view ${entity.replace(/_/g, ' ')}`,
            code: 'READ_SCOPE',
            entity,
        }),
    };
}

/**
 * Parameter for the licence filter. Embed twice in a tagged template:
 *   AND (${p}::text[] IS NULL OR t.license_number = ANY(${p}::text[]))
 * `null` disables the filter (admin / director / unscoped users). Neon's HTTP
 * driver serialises a JS string array as a Postgres array, and a NULL text[]
 * short-circuits the OR, so every branch of a handler can carry the same clause.
 */
export function licenseScopeParam(scope: ReadScope | string[] | null | undefined): string[] | null {
    const list = Array.isArray(scope) ? scope : scope?.licenseScope ?? null;
    return list && list.length ? list : null;
}

/** JS-side counterpart for rows already in memory (NULL licence passes). */
export function inLicenseScope(license: string | null | undefined, scope: ReadScope | string[] | null | undefined): boolean {
    const list = licenseScopeParam(scope);
    if (!list) return true;
    if (!license) return true;
    return list.includes(license);
}
