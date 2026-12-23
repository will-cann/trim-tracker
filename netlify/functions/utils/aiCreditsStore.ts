import { sql } from './db';
import type { AiWorkflow } from '../../../shared/billing/plans';
import type { BillingMode, CreditSourceType, LedgerEntryType, SubscriptionStatus } from '../../../shared/billing/types';

/**
 * SQL for `ai_credit_grants` / `ai_credit_ledger` (migration 073) and the
 * slice of `billing_accounts` (072) the credit engine locks. No rules live
 * here: aiCredits.ts decides what to reserve, consume and refuse; this file
 * only runs statements inside the transaction it is handed.
 *
 * Every function that mutates takes a `Queryable` — a `PoolClient` from
 * `pool.connect()` mid-transaction — so the account row lock taken by
 * `lockAccount` covers the whole reserve / settle / grant sequence.
 */

export interface Queryable {
    query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface CreditAccountRow {
    company_id: string;
    billing_mode: BillingMode;
    subscription_status: SubscriptionStatus;
    included_monthly_microcredits: number;
    cached_microcredit_balance: number;
    trial_ends_at: string | null;
    current_period_start: string | null;
    current_period_end: string | null;
}

export interface GrantRow {
    id: string;
    company_id: string;
    source_type: CreditSourceType;
    idempotency_key: string | null;
    invoice_id: string | null;
    initial_microcredits: number;
    remaining_microcredits: number;
    expires_at: string | null;
    created_at: string;
}

export interface LedgerRow {
    id: string;
    company_id: string;
    user_id: string | null;
    request_id: string;
    entry_type: LedgerEntryType;
    workflow: AiWorkflow | null;
    model: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read_tokens: number | null;
    cache_write_tokens: number | null;
    delta_microcredits: number;
    balance_after_microcredits: number;
    metadata: Record<string, unknown>;
    shadow: boolean;
    settled: boolean;
    created_at: string;
}

export interface LedgerInsert {
    companyId: string;
    userId: string | null;
    requestId: string;
    entryType: LedgerEntryType;
    workflow: AiWorkflow | null;
    model?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    cacheReadTokens?: number | null;
    cacheWriteTokens?: number | null;
    deltaMicrocredits: number;
    balanceAfterMicrocredits: number;
    metadata?: Record<string, unknown>;
    shadow: boolean;
    settled?: boolean;
}

export interface GrantInsert {
    companyId: string;
    sourceType: CreditSourceType;
    idempotencyKey: string;
    microcredits: number;
    expiresAt: string | null;
    invoiceId?: string | null;
}

/** Postgres 42P01 undefined_table: migrations 072/073 not applied yet. */
export const isMissingTable = (err: unknown): boolean => (err as { code?: string } | null)?.code === '42P01';

const int = (v: unknown): number => {
    if (typeof v === 'number') return v;
    if (typeof v === 'bigint') return Number(v);
    if (typeof v === 'string' && v.trim()) return Number(v);
    return 0;
};
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));

const toAccount = (r: any): CreditAccountRow => ({
    company_id: String(r.company_id),
    billing_mode: r.billing_mode,
    subscription_status: r.subscription_status,
    included_monthly_microcredits: int(r.included_monthly_microcredits),
    cached_microcredit_balance: int(r.cached_microcredit_balance),
    trial_ends_at: iso(r.trial_ends_at),
    current_period_start: iso(r.current_period_start),
    current_period_end: iso(r.current_period_end),
});

const toGrant = (r: any): GrantRow => ({
    id: String(r.id),
    company_id: String(r.company_id),
    source_type: r.source_type,
    idempotency_key: r.idempotency_key ?? null,
    invoice_id: r.invoice_id ?? null,
    initial_microcredits: int(r.initial_microcredits),
    remaining_microcredits: int(r.remaining_microcredits),
    expires_at: iso(r.expires_at),
    created_at: iso(r.created_at) ?? '',
});

export const toLedger = (r: any): LedgerRow => ({
    id: String(r.id),
    company_id: String(r.company_id),
    user_id: r.user_id ?? null,
    request_id: String(r.request_id),
    entry_type: r.entry_type,
    workflow: r.workflow ?? null,
    model: r.model ?? null,
    input_tokens: r.input_tokens == null ? null : int(r.input_tokens),
    output_tokens: r.output_tokens == null ? null : int(r.output_tokens),
    cache_read_tokens: r.cache_read_tokens == null ? null : int(r.cache_read_tokens),
    cache_write_tokens: r.cache_write_tokens == null ? null : int(r.cache_write_tokens),
    delta_microcredits: int(r.delta_microcredits),
    balance_after_microcredits: int(r.balance_after_microcredits),
    metadata: r.metadata && typeof r.metadata === 'object' ? r.metadata : {},
    shadow: r.shadow === true,
    settled: r.settled === true,
    created_at: iso(r.created_at) ?? '',
});

const ACCOUNT_COLUMNS = `company_id, billing_mode, subscription_status, included_monthly_microcredits,
       cached_microcredit_balance, trial_ends_at, current_period_start, current_period_end`;

/** `SELECT … FOR UPDATE` on the company's billing row; null when the company has none (or 072 is unrun). */
export async function lockAccount(client: Queryable, companyId: string): Promise<CreditAccountRow | null> {
    try {
        const { rows } = await client.query(
            `SELECT ${ACCOUNT_COLUMNS} FROM billing_accounts WHERE company_id = $1 FOR UPDATE`,
            [companyId],
        );
        return rows[0] ? toAccount(rows[0]) : null;
    } catch (err) {
        if (isMissingTable(err)) return null;
        throw err;
    }
}

/** Read-only variant for balance lookups outside a transaction. */
export async function findAccount(companyId: string): Promise<CreditAccountRow | null> {
    try {
        const { rows } = await sql`
            SELECT company_id, billing_mode, subscription_status, included_monthly_microcredits,
                   cached_microcredit_balance, trial_ends_at, current_period_start, current_period_end
              FROM billing_accounts WHERE company_id = ${companyId}
        `;
        return rows[0] ? toAccount(rows[0]) : null;
    } catch (err) {
        if (isMissingTable(err)) return null;
        throw err;
    }
}

const LIVE_GRANT_WHERE = `company_id = $1 AND remaining_microcredits > 0 AND (expires_at IS NULL OR expires_at > $2)`;
/** FIFO burn order: soonest expiry first (trial → monthly → rollover packs), then oldest. */
const FIFO_ORDER = `ORDER BY expires_at ASC NULLS LAST, created_at ASC`;

/** Unexpired grants with credit left, in burn order. Pass `forUpdate` inside a transaction that will consume them. */
export async function liveGrants(client: Queryable, companyId: string, opts: { asOf?: Date; forUpdate?: boolean } = {}): Promise<GrantRow[]> {
    const asOf = (opts.asOf ?? new Date()).toISOString();
    const { rows } = await client.query(
        `SELECT id, company_id, source_type, idempotency_key, invoice_id, initial_microcredits, remaining_microcredits, expires_at, created_at
           FROM ai_credit_grants WHERE ${LIVE_GRANT_WHERE} ${FIFO_ORDER}${opts.forUpdate ? ' FOR UPDATE' : ''}`,
        [companyId, asOf],
    );
    return rows.map(toGrant);
}

/** Live grants read through the HTTP driver (no lock) for balance reporting. */
export async function liveGrantsNoLock(companyId: string, asOf: Date = new Date()): Promise<GrantRow[]> {
    try {
        const { rows } = await sql`
            SELECT id, company_id, source_type, idempotency_key, invoice_id, initial_microcredits, remaining_microcredits, expires_at, created_at
              FROM ai_credit_grants
             WHERE company_id = ${companyId} AND remaining_microcredits > 0 AND (expires_at IS NULL OR expires_at > ${asOf.toISOString()})
             ORDER BY expires_at ASC NULLS LAST, created_at ASC
        `;
        return rows.map(toGrant);
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}

export async function sumLiveRemaining(client: Queryable, companyId: string, asOf: Date = new Date()): Promise<number> {
    const { rows } = await client.query(
        `SELECT COALESCE(SUM(remaining_microcredits), 0) AS total FROM ai_credit_grants WHERE ${LIVE_GRANT_WHERE}`,
        [companyId, asOf.toISOString()],
    );
    return int(rows[0]?.total);
}

/**
 * Microcredits held by open (unsettled, non-shadow) reservations. Shadow
 * reservations are logged but never hold balance.
 */
export async function openReservedTotal(client: Queryable, companyId: string, opts: { excludeRequestId?: string } = {}): Promise<number> {
    const values: unknown[] = [companyId];
    let extra = '';
    if (opts.excludeRequestId) {
        values.push(opts.excludeRequestId);
        extra = ' AND request_id <> $2';
    }
    const { rows } = await client.query(
        `SELECT COALESCE(SUM(-delta_microcredits), 0) AS total FROM ai_credit_ledger
          WHERE company_id = $1 AND entry_type = 'reserve' AND settled = false AND shadow = false${extra}`,
        values,
    );
    return int(rows[0]?.total);
}

export async function openReservedTotalNoLock(companyId: string): Promise<number> {
    try {
        const { rows } = await sql`
            SELECT COALESCE(SUM(-delta_microcredits), 0) AS total FROM ai_credit_ledger
             WHERE company_id = ${companyId} AND entry_type = 'reserve' AND settled = false AND shadow = false
        `;
        return int(rows[0]?.total);
    } catch (err) {
        if (isMissingTable(err)) return 0;
        throw err;
    }
}

/** Inserts one ledger row; `UNIQUE (request_id, entry_type)` makes a repeat a no-op (returns null). */
export async function insertLedger(client: Queryable, entry: LedgerInsert): Promise<LedgerRow | null> {
    const { rows } = await client.query(
        `INSERT INTO ai_credit_ledger (
            company_id, user_id, request_id, entry_type, workflow, model,
            input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
            delta_microcredits, balance_after_microcredits, metadata, shadow, settled
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15)
         ON CONFLICT (request_id, entry_type) DO NOTHING
         RETURNING *`,
        [
            entry.companyId, entry.userId, entry.requestId, entry.entryType, entry.workflow, entry.model ?? null,
            entry.inputTokens ?? null, entry.outputTokens ?? null, entry.cacheReadTokens ?? null, entry.cacheWriteTokens ?? null,
            Math.round(entry.deltaMicrocredits), Math.round(entry.balanceAfterMicrocredits), JSON.stringify(entry.metadata ?? {}),
            entry.shadow, entry.settled ?? false,
        ],
    );
    return rows[0] ? toLedger(rows[0]) : null;
}

/** The open reserve row for a request, locked, or null when it was already settled / released / reaped. */
export async function lockOpenReservation(client: Queryable, requestId: string): Promise<LedgerRow | null> {
    const { rows } = await client.query(
        `SELECT * FROM ai_credit_ledger WHERE request_id = $1 AND entry_type = 'reserve' AND settled = false FOR UPDATE`,
        [requestId],
    );
    return rows[0] ? toLedger(rows[0]) : null;
}

export async function markReservationSettled(client: Queryable, requestId: string): Promise<boolean> {
    const { rows } = await client.query(
        `UPDATE ai_credit_ledger SET settled = true WHERE request_id = $1 AND entry_type = 'reserve' AND settled = false RETURNING id`,
        [requestId],
    );
    return rows.length > 0;
}

export interface GrantConsumption { grantId: string; sourceType: CreditSourceType; consumed: number; remainingAfter: number; }

/**
 * Burns `microcredits` across live grants FIFO (locks them first). Returns
 * what came out of each grant; `shortfall` is what could not be covered
 * when the balance ran out mid-call (the caller records it, never throws —
 * the work already happened).
 */
export async function consumeGrants(client: Queryable, companyId: string, microcredits: number, asOf: Date = new Date()): Promise<{ consumed: GrantConsumption[]; total: number; shortfall: number }> {
    let remaining = Math.max(0, Math.round(microcredits));
    const consumed: GrantConsumption[] = [];
    if (remaining === 0) return { consumed, total: 0, shortfall: 0 };
    const grants = await liveGrants(client, companyId, { asOf, forUpdate: true });
    for (const grant of grants) {
        if (remaining <= 0) break;
        const take = Math.min(grant.remaining_microcredits, remaining);
        if (take <= 0) continue;
        const { rows } = await client.query(
            `UPDATE ai_credit_grants SET remaining_microcredits = remaining_microcredits - $2 WHERE id = $1 RETURNING remaining_microcredits`,
            [grant.id, take],
        );
        consumed.push({ grantId: grant.id, sourceType: grant.source_type, consumed: take, remainingAfter: int(rows[0]?.remaining_microcredits) });
        remaining -= take;
    }
    const total = consumed.reduce((s, c) => s + c.consumed, 0);
    return { consumed, total, shortfall: remaining };
}

/** `INSERT … ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`; null when the key was already used. */
export async function insertGrant(client: Queryable, input: GrantInsert): Promise<GrantRow | null> {
    const { rows } = await client.query(
        `INSERT INTO ai_credit_grants (company_id, source_type, idempotency_key, invoice_id, initial_microcredits, remaining_microcredits, expires_at)
         VALUES ($1, $2, $3, $4, $5, $5, $6)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [input.companyId, input.sourceType, input.idempotencyKey, input.invoiceId ?? null, Math.round(input.microcredits), input.expiresAt],
    );
    return rows[0] ? toGrant(rows[0]) : null;
}

export async function updateCachedBalance(client: Queryable, companyId: string, balance: number): Promise<void> {
    try {
        await client.query(
            `UPDATE billing_accounts SET cached_microcredit_balance = $2, updated_at = NOW() WHERE company_id = $1`,
            [companyId, Math.round(balance)],
        );
    } catch (err) {
        if (isMissingTable(err)) return;
        throw err;
    }
}

/** Reserve rows still open after `olderThanMinutes` — Lambdas that died before settling. */
export async function openReservations(olderThanMinutes: number, limit = 500): Promise<LedgerRow[]> {
    try {
        const { rows } = await sql`
            SELECT * FROM ai_credit_ledger
             WHERE entry_type = 'reserve' AND settled = false
               AND created_at < NOW() - (${olderThanMinutes} || ' minutes')::interval
             ORDER BY created_at ASC
             LIMIT ${limit}
        `;
        return rows.map(toLedger);
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}

export interface ExpiredGrant { grantId: string; companyId: string; sourceType: CreditSourceType; expiredMicrocredits: number; }

/** Zeroes every grant past its expiry that still had credit, returning what each one lost. */
export async function expireGrants(client: Queryable, asOf: Date): Promise<ExpiredGrant[]> {
    const { rows } = await client.query(
        `UPDATE ai_credit_grants g
            SET remaining_microcredits = 0
           FROM (SELECT id, remaining_microcredits FROM ai_credit_grants
                  WHERE remaining_microcredits > 0 AND expires_at IS NOT NULL AND expires_at <= $1
                  FOR UPDATE) old
          WHERE g.id = old.id
      RETURNING g.id, g.company_id, g.source_type, old.remaining_microcredits AS expired_microcredits`,
        [asOf.toISOString()],
    );
    return rows.map((r: any) => ({ grantId: String(r.id), companyId: String(r.company_id), sourceType: r.source_type, expiredMicrocredits: int(r.expired_microcredits) }));
}

/** Rewrites every cached balance from the grants table; returns how many rows changed. */
export async function reconcileCachedBalancesSql(asOf: Date = new Date()): Promise<number> {
    try {
        const { rows } = await sql`
            UPDATE billing_accounts b
               SET cached_microcredit_balance = live.total, updated_at = NOW()
              FROM (SELECT b2.company_id,
                           COALESCE((SELECT SUM(g.remaining_microcredits) FROM ai_credit_grants g
                                      WHERE g.company_id = b2.company_id AND g.remaining_microcredits > 0
                                        AND (g.expires_at IS NULL OR g.expires_at > ${asOf.toISOString()})), 0) AS total
                      FROM billing_accounts b2) live
             WHERE live.company_id = b.company_id AND b.cached_microcredit_balance IS DISTINCT FROM live.total
         RETURNING b.company_id
        `;
        return rows.length;
    } catch (err) {
        if (isMissingTable(err)) return 0;
        throw err;
    }
}

// ── Usage reporting (HTTP driver, read-only) ────────────────────────────

export interface WorkflowUsageRow { workflow: AiWorkflow; microcredits: number; calls: number; }
export interface UserUsageRow { user_id: string | null; user_name: string | null; microcredits: number; calls: number; }
export interface DayUsageRow { date: string; microcredits: number; }

/**
 * Settled calls in a window. The charge for a call lives in the settle
 * row's `metadata.chargedMicrocredits` (the reserve/settle delta pair nets
 * to the same number, but one column is far cheaper to aggregate).
 */
export async function usageByWorkflow(companyId: string, from: string, to: string): Promise<WorkflowUsageRow[]> {
    try {
        const { rows } = await sql`
            SELECT workflow,
                   COALESCE(SUM((metadata->>'chargedMicrocredits')::bigint), 0) AS microcredits,
                   COUNT(*) AS calls
              FROM ai_credit_ledger
             WHERE company_id = ${companyId} AND entry_type = 'settle' AND created_at >= ${from} AND created_at < ${to}
             GROUP BY workflow ORDER BY microcredits DESC
        `;
        return rows.map((r: any) => ({ workflow: r.workflow, microcredits: int(r.microcredits), calls: int(r.calls) }));
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}

export async function usageByUser(companyId: string, from: string, to: string): Promise<UserUsageRow[]> {
    try {
        const { rows } = await sql`
            SELECT l.user_id, u.name AS user_name,
                   COALESCE(SUM((l.metadata->>'chargedMicrocredits')::bigint), 0) AS microcredits,
                   COUNT(*) AS calls
              FROM ai_credit_ledger l
              LEFT JOIN users u ON u.id = l.user_id
             WHERE l.company_id = ${companyId} AND l.entry_type = 'settle' AND l.created_at >= ${from} AND l.created_at < ${to}
             GROUP BY l.user_id, u.name ORDER BY microcredits DESC
        `;
        return rows.map((r: any) => ({ user_id: r.user_id ?? null, user_name: r.user_name ?? null, microcredits: int(r.microcredits), calls: int(r.calls) }));
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}

export async function usageByDay(companyId: string, from: string, to: string): Promise<DayUsageRow[]> {
    try {
        const { rows } = await sql`
            SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date,
                   COALESCE(SUM((metadata->>'chargedMicrocredits')::bigint), 0) AS microcredits
              FROM ai_credit_ledger
             WHERE company_id = ${companyId} AND entry_type = 'settle' AND created_at >= ${from} AND created_at < ${to}
             GROUP BY 1 ORDER BY 1 ASC
        `;
        return rows.map((r: any) => ({ date: String(r.date), microcredits: int(r.microcredits) }));
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}

export async function recentLedger(companyId: string, from: string, to: string, limit = 200): Promise<Array<LedgerRow & { user_name: string | null }>> {
    try {
        const { rows } = await sql`
            SELECT l.*, u.name AS user_name
              FROM ai_credit_ledger l
              LEFT JOIN users u ON u.id = l.user_id
             WHERE l.company_id = ${companyId} AND l.created_at >= ${from} AND l.created_at < ${to}
             ORDER BY l.created_at DESC
             LIMIT ${limit}
        `;
        return rows.map((r: any) => ({ ...toLedger(r), user_name: r.user_name ?? null }));
    } catch (err) {
        if (isMissingTable(err)) return [];
        throw err;
    }
}
