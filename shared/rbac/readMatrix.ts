/**
 * Department → synced-entity read matrix and financial-field redaction.
 *
 * Source: docs/briefs/self-serve-billing-brief.md §2.D. Reads of Metrc-mirrored
 * data are free; this matrix decides *which* mirrored entities a free user can
 * see based on role and departments, and `redactFinancials` strips wholesale /
 * cost fields from rows for users without `can_view_financials`.
 *
 * Dependency-free (see shared/README.md): used by netlify/functions/utils/readScope.ts
 * and available to the UI for hiding navigation it cannot read.
 */

export type ReadRole = 'admin' | 'director' | 'department_manager' | 'technician';
export type ReadDepartment =
  | 'cultivation'
  | 'extraction'
  | 'post_harvest'
  | 'trim'
  | 'procurement'
  | 'lab'
  | 'compliance';

export type SyncedEntity =
  | 'plants'
  | 'plant_batches'
  | 'harvests'
  | 'rooms'
  | 'strains'
  | 'packages'
  | 'metrc_items'
  | 'extraction_logs'
  | 'manifest_analytics'
  | 'sync_status';

export const SYNCED_ENTITIES: readonly SyncedEntity[] = [
  'plants',
  'plant_batches',
  'harvests',
  'rooms',
  'strains',
  'packages',
  'metrc_items',
  'extraction_logs',
  'manifest_analytics',
  'sync_status',
] as const;

/** Brief §2.D. `compliance` sees everything (incl. sync status and /manifest analytics). */
export const DEPARTMENT_READ_MATRIX: Record<ReadDepartment, readonly SyncedEntity[]> = {
  cultivation: ['plants', 'plant_batches', 'harvests', 'rooms', 'strains'],
  post_harvest: ['harvests', 'packages', 'rooms'],
  trim: ['harvests', 'packages', 'rooms'],
  extraction: ['packages', 'metrc_items', 'extraction_logs'],
  lab: ['packages', 'metrc_items', 'extraction_logs'],
  compliance: SYNCED_ENTITIES,
  procurement: ['packages', 'metrc_items'],
} as const;

export interface ReadMatrixOptions {
  /**
   * Legacy accounts pre-date departments: every non-director today has
   * `departments = []` and full read access. To avoid cutting them off the
   * moment this ships, a user with zero departments keeps full read unless
   * strict mode is on (server env `RBAC_STRICT_READS=true`). Once every
   * member has departments assigned, flip strict on.
   */
  strict?: boolean;
}

export function isPrivilegedRole(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'director';
}

/** Entities a role + departments combination may read. */
export function readableEntities(
  role: string | null | undefined,
  departments: readonly string[] | null | undefined,
  opts: ReadMatrixOptions = {},
): readonly SyncedEntity[] {
  if (isPrivilegedRole(role)) return SYNCED_ENTITIES;
  const depts = (departments ?? []).filter((d): d is ReadDepartment => d in DEPARTMENT_READ_MATRIX);
  if (depts.length === 0) return opts.strict ? [] : SYNCED_ENTITIES;
  const out = new Set<SyncedEntity>();
  for (const d of depts) for (const e of DEPARTMENT_READ_MATRIX[d]) out.add(e);
  return SYNCED_ENTITIES.filter((e) => out.has(e));
}

/**
 * Whether a user may read a synced entity. Admin / director always can.
 * Department membership is what grants reads; role level does not widen it
 * (a `department_manager` in `trim` cannot read the plant map either).
 */
export function canReadEntity(
  role: string | null | undefined,
  departments: readonly string[] | null | undefined,
  entity: SyncedEntity,
  opts: ReadMatrixOptions = {},
): boolean {
  return readableEntities(role, departments, opts).includes(entity);
}

/**
 * Default for `can_view_financials` when the column is absent (pre-migration 074)
 * or unset: brief §2.C.3 — admin/director and department managers in
 * procurement / compliance see money; everyone else is redacted.
 */
export function defaultCanViewFinancials(
  role: string | null | undefined,
  departments: readonly string[] | null | undefined,
): boolean {
  if (isPrivilegedRole(role)) return true;
  if (role !== 'department_manager') return false;
  const depts = departments ?? [];
  return depts.includes('procurement') || depts.includes('compliance');
}

/**
 * Keys treated as financial on every entity's rows (snake_case from SQL and
 * camelCase after formatting). Audit of the current schema:
 *   - `manifest_sessions.wholesale_value` → manifest analytics summary / rows.
 *   - ordering: `vendor_products.unit_price`, `case_price`; `order_lines.unit_price`,
 *     `line_total` (served by the ordering endpoints, listed here for reuse).
 *   - `packages`, `harvests`, `extraction_logs`, `plants`, `rooms` carry no price
 *     columns today; the names below are what Metrc / a future cost import would
 *     add, so redaction is already in place when they land.
 */
export const GENERIC_FINANCIAL_KEYS: readonly string[] = [
  'wholesale_value', 'wholesaleValue',
  'wholesale_unit_price', 'wholesaleUnitPrice',
  'wholesale_total', 'wholesaleTotal',
  'wholesale_price', 'wholesalePrice',
  'total_wholesale', 'totalWholesale',
  'unit_price', 'unitPrice',
  'case_price', 'casePrice',
  'line_total', 'lineTotal',
  'cost_basis', 'costBasis',
  'cost_per_unit', 'costPerUnit',
  'cost_per_g', 'costPerG',
  'vendor_cost', 'vendorCost',
  'total_cost', 'totalCost',
  'retail_value', 'retailValue',
] as const;

export const FINANCIAL_FIELDS: Record<SyncedEntity, readonly string[]> = {
  plants: [],
  plant_batches: [],
  harvests: [],
  rooms: [],
  strains: [],
  packages: ['wholesale_unit_price', 'wholesaleUnitPrice', 'wholesale_total', 'wholesaleTotal', 'cost_basis', 'costBasis', 'cost_per_unit', 'costPerUnit'],
  metrc_items: [],
  extraction_logs: ['cost_per_g', 'costPerG', 'total_cost', 'totalCost'],
  manifest_analytics: ['wholesale_value', 'wholesaleValue'],
  sync_status: [],
};

const COST_PREFIX = /^(cost|wholesale)([A-Z_]|$)/;

export function isFinancialKey(key: string, entity?: SyncedEntity): boolean {
  if (entity && FINANCIAL_FIELDS[entity].includes(key)) return true;
  if (GENERIC_FINANCIAL_KEYS.includes(key)) return true;
  return COST_PREFIX.test(key);
}

/**
 * Remove financial keys from each row when the caller may not view them.
 * Non-financial keys are left untouched; rows are shallow-copied, never mutated.
 * Nested plain objects one level down (e.g. a `summary` block) are redacted too.
 */
export function redactFinancials<T extends Record<string, unknown>>(
  rows: readonly T[],
  entity: SyncedEntity,
  canView: boolean,
): T[] {
  if (canView) return rows.slice();
  return rows.map((row) => redactRecord(row, entity));
}

/** Single-object form of `redactFinancials` for non-list responses. */
export function redactFinancialRecord<T extends Record<string, unknown>>(
  record: T,
  entity: SyncedEntity,
  canView: boolean,
): T {
  return canView ? record : redactRecord(record, entity);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

function redactRecord<T extends Record<string, unknown>>(row: T, entity: SyncedEntity): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (isFinancialKey(key, entity)) continue;
    if (isPlainObject(value)) {
      out[key] = redactRecord(value, entity);
    } else if (Array.isArray(value) && value.some(isPlainObject)) {
      out[key] = value.map((v) => (isPlainObject(v) ? redactRecord(v, entity) : v));
    } else {
      out[key] = value;
    }
  }
  return out as T;
}
