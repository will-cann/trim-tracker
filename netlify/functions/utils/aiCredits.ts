import { randomUUID } from 'node:crypto';
import { pool } from './db';
import { captureError } from './sentry';
import {
    MIN_CALL_MICROCREDITS,
    RESERVE_CEILINGS,
    STALE_RESERVATION_MINUTES,
    isLowCredit,
    microcreditsForUsd,
    rawCostUsd,
    sumUsage,
    type AiWorkflow,
    type TokenUsage,
} from '../../../shared/billing/plans';
import type {
    BillingErrorBody,
    BillingErrorCode,
    CreditBalance,
    CreditLedgerEntry,
    CreditReservation,
    CreditUsageBreakdown,
    GrantCreditsFn,
    GrantCreditsInput,
    SubscriptionStatus,
} from '../../../shared/billing/types';
import {
    consumeGrants,
    expireGrants,
    findAccount,
    insertGrant,
    insertLedger,
    isMissingTable,
    liveGrantsNoLock,
    lockAccount,
    lockOpenReservation,
    markReservationSettled,
    openReservations,
    openReservedTotal,
    openReservedTotalNoLock,
    recentLedger,
    reconcileCachedBalancesSql,
    sumLiveRemaining,
    updateCachedBalance,
    usageByDay,
    usageByUser,
    usageByWorkflow,
    type CreditAccountRow,
    type LedgerInsert,
    type LedgerRow,
    type Queryable,
} from './aiCreditsStore';

/**
 * AI credit engine: reserve → run → settle around every Anthropic / Deepgram
 * call. Brief: docs/briefs/self-serve-billing-brief.md §3.
 *
 * Shadow mode (the default until BILLING_SHADOW_MODE=false) writes every call
 * to the ledger with `shadow = true` and never refuses: reservations do not
 * hold balance and a zero balance only records a shortfall. What a call
 * actually cost is still burned from the grants on settle, so the balance a
 * workspace sees moves with its usage and is already honest when enforcement
 * is switched on. Grandfathered / enterprise / internal accounts and companies
 * with no billing row are metered the same way.
 *
 * The engine must never take a workflow down: a database that lacks the
 * billing tables, a dead pool or any other failure degrades to an
 * unpersisted shadow reservation (logged once), and a settle that fails is
 * reported to Sentry while the user still gets their answer. Refusals only
 * happen on a clean read of a self-serve account that is enforcing.
 */

export const UPGRADE_PATH = '/settings?section=billing';

export class AiCreditsError extends Error {
    readonly statusCode = 402 as const;
    readonly body: BillingErrorBody;
    constructor(body: BillingErrorBody) {
        super(body.error);
        this.name = 'AiCreditsError';
        this.body = body;
    }
}

/** BILLING_SHADOW_MODE !== 'false' || (DEV_BYPASS_AUTH === 'true' && DEV_ENFORCE_BILLING !== 'true') */
export function isShadowMode(): boolean {
    if (process.env.BILLING_SHADOW_MODE !== 'false') return true;
    if (process.env.DEV_BYPASS_AUTH === 'true' && process.env.DEV_ENFORCE_BILLING !== 'true') return true;
    return false;
}

export interface ReserveInput { companyId: string; userId: string | null; workflow: AiWorkflow; ceilingMicrocredits?: number; requestId?: string; }
export type ReserveResult = { ok: true; reservation: CreditReservation } | { ok: false; statusCode: 402; body: BillingErrorBody };

export interface SettleActual { model?: string; usage?: TokenUsage; microcredits?: number; metadata?: Record<string, unknown>; }
export interface SettleResult { chargedMicrocredits: number; balanceAfterMicrocredits: number; }

export interface CreditMeter {
    usage(model: string, usage: TokenUsage): void;
    addMicrocredits(n: number): void;
    reservation: CreditReservation | null;
}

/**
 * Reservations that never reached the database (tables missing, pool down).
 * Settling one only writes the log line — there is no row to close.
 */
const unpersisted = new WeakSet<CreditReservation>();

let warnedUnavailable = false;
function warnUnavailable(stage: string, err: unknown): void {
    if (isMissingTable(err)) {
        if (!warnedUnavailable) {
            warnedUnavailable = true;
            console.warn('[ai-credits] billing tables missing (run migrations 072/073); metering in unpersisted shadow mode.');
        }
        return;
    }
    console.warn(`[ai-credits] ${stage} failed; continuing without metering:`, err instanceof Error ? err.message : err);
    captureError(err, { function: 'ai-credits', stage });
}

async function withTransaction<T>(fn: (client: Queryable) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

const isoNow = () => new Date().toISOString();

function shadowFor(account: CreditAccountRow | null): boolean {
    return isShadowMode() || !account || account.billing_mode !== 'self_serve';
}

function refusal(code: BillingErrorCode, error: string, account: CreditAccountRow | null, extra: { availableMicrocredits?: number; requiredMicrocredits?: number; workflow?: AiWorkflow }): BillingErrorBody {
    return {
        error,
        code,
        billing: {
            subscriptionStatus: (account?.subscription_status ?? 'trialing') as SubscriptionStatus,
            trialEndsAt: account?.trial_ends_at ?? null,
            ...extra,
        },
        upgradePath: UPGRADE_PATH,
    };
}

function logLine(reservation: CreditReservation, entry: 'reserve' | 'settle' | 'release' | 'refused', details: Record<string, unknown>): void {
    const parts = [`[ai-credits] ${entry}`, `workflow=${reservation.workflow}`, `shadow=${reservation.shadow}`, `reserved=${reservation.reservedMicrocredits}`];
    for (const [k, v] of Object.entries(details)) if (v !== undefined) parts.push(`${k}=${v}`);
    parts.push(`company=${reservation.companyId}`, `request=${reservation.requestId}`);
    console.log(parts.join(' '));
}

const WORKFLOW_LABEL: Record<AiWorkflow, string> = {
    ai_chat: 'AI chat',
    pick_list_parse: 'pick list reading',
    invoice_parse: 'invoice reading',
    room_schematic: 'schematic import',
    product_match: 'AI product matching',
    report_generate: 'report generation',
    vendor_menu_parse: 'vendor menu parsing',
    inbound_menu_parse: 'inbound menu parsing',
    voice_stt: 'voice transcription',
};

/**
 * One transaction: lock the billing row → compute what is available → refuse
 * (enforcing self-serve accounts only) or write the `reserve` row.
 */
export async function reserveCredits(input: ReserveInput): Promise<ReserveResult> {
    const requestId = input.requestId ?? randomUUID();
    const ceiling = Math.max(MIN_CALL_MICROCREDITS, Math.round(input.ceilingMicrocredits ?? RESERVE_CEILINGS[input.workflow]));
    const base = { requestId, companyId: input.companyId, userId: input.userId, workflow: input.workflow, reservedMicrocredits: ceiling };

    try {
        return await withTransaction<ReserveResult>(async (client) => {
            const account = await lockAccount(client, input.companyId);
            const shadow = shadowFor(account);
            let balanceAfter = account?.cached_microcredit_balance ?? 0;

            if (!shadow && account) {
                if (account.subscription_status === 'trial_expired') {
                    return { ok: false, statusCode: 402, body: refusal('TRIAL_EXPIRED', `Your free trial has ended. Activate the workspace to keep using ${WORKFLOW_LABEL[input.workflow]}.`, account, { workflow: input.workflow }) };
                }
                if (account.subscription_status === 'canceled' || account.subscription_status === 'unpaid') {
                    return { ok: false, statusCode: 402, body: refusal('SUBSCRIPTION_INACTIVE', `This workspace's subscription is ${account.subscription_status === 'canceled' ? 'canceled' : 'unpaid'}. Reactivate it to use ${WORKFLOW_LABEL[input.workflow]}.`, account, { workflow: input.workflow }) };
                }
                const live = await sumLiveRemaining(client, input.companyId);
                const held = await openReservedTotal(client, input.companyId);
                const available = live - held;
                // A tiny balance can still run a small call: refuse only below the
                // per-call floor, not below the full ceiling.
                const floor = Math.min(ceiling, MIN_CALL_MICROCREDITS);
                if (available < floor) {
                    const reservation: CreditReservation = { ...base, shadow: false, createdAt: isoNow() };
                    logLine(reservation, 'refused', { available, floor });
                    return {
                        ok: false,
                        statusCode: 402,
                        body: refusal('INSUFFICIENT_CREDITS', `This workspace is out of AI credits, so ${WORKFLOW_LABEL[input.workflow]} is paused. A director can top up under Settings → Billing.`, account, {
                            availableMicrocredits: Math.max(0, available),
                            requiredMicrocredits: floor,
                            workflow: input.workflow,
                        }),
                    };
                }
                balanceAfter = available - ceiling;
            }

            const reservation: CreditReservation = { ...base, shadow, createdAt: isoNow() };
            const row = await insertLedger(client, {
                companyId: input.companyId,
                userId: input.userId,
                requestId,
                entryType: 'reserve',
                workflow: input.workflow,
                deltaMicrocredits: -ceiling,
                balanceAfterMicrocredits: balanceAfter,
                shadow,
                settled: false,
            });
            if (!row) {
                // Same requestId reserved twice: treat as already reserved.
                const existing = await lockOpenReservation(client, requestId);
                if (existing) reservation.createdAt = existing.created_at;
            }
            return { ok: true, reservation };
        });
    } catch (err) {
        warnUnavailable('reserve', err);
        const reservation: CreditReservation = { ...base, shadow: true, createdAt: isoNow() };
        unpersisted.add(reservation);
        return { ok: true, reservation };
    }
}

function tokensOf(usage: TokenUsage | undefined): Pick<LedgerInsert, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'> {
    if (!usage) return { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
    return {
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        cacheReadTokens: usage.cacheReadTokens ?? null,
        cacheWriteTokens: usage.cacheWriteTokens ?? null,
    };
}

function actualMicrocredits(actual: SettleActual): number {
    if (typeof actual.microcredits === 'number' && Number.isFinite(actual.microcredits)) return Math.max(0, Math.round(actual.microcredits));
    if (actual.usage) return microcreditsForUsd(rawCostUsd(actual.model, actual.usage));
    return 0;
}

/**
 * Closes a reservation: `settle` charges what the call really cost,
 * `release` charges nothing. Both lock the account, burn grants FIFO (shadow
 * or not — shadow only means the call was never refused and held no balance
 * while it ran), write the closing row (delta = reserved − actual, so the
 * pair nets to −actual), flag the reserve row settled and refresh the cache.
 */
async function closeReservation(reservation: CreditReservation, entryType: 'settle' | 'release', actual: SettleActual): Promise<SettleResult> {
    const charged = entryType === 'release' ? 0 : actualMicrocredits(actual);
    const tokenText = actual.usage ? `${actual.usage.inputTokens}/${actual.usage.outputTokens}/${actual.usage.cacheReadTokens ?? 0}/${actual.usage.cacheWriteTokens ?? 0}` : undefined;

    if (unpersisted.has(reservation)) {
        logLine(reservation, entryType, { charged, model: actual.model, tokens: tokenText, persisted: false });
        return { chargedMicrocredits: charged, balanceAfterMicrocredits: 0 };
    }

    try {
        const result = await withTransaction<SettleResult>(async (client) => {
            const account = await lockAccount(client, reservation.companyId);
            const open = await lockOpenReservation(client, reservation.requestId);
            if (!open) {
                // Already settled, released, or reaped. Nothing left to close.
                const live = await sumLiveRemaining(client, reservation.companyId);
                return { chargedMicrocredits: 0, balanceAfterMicrocredits: live - (await openReservedTotal(client, reservation.companyId)) };
            }
            const shadow = open.shadow;
            const reserved = -open.delta_microcredits;
            const metadata: Record<string, unknown> = { ...(actual.metadata ?? {}), chargedMicrocredits: charged };

            // A company without a billing row has no grants to burn; skip the lock.
            if (account && charged > 0) {
                const burn = await consumeGrants(client, reservation.companyId, charged);
                metadata.grants = burn.consumed.map(c => ({ grantId: c.grantId, sourceType: c.sourceType, microcredits: c.consumed }));
                if (burn.shortfall > 0) metadata.shortfallMicrocredits = burn.shortfall;
            }

            await markReservationSettled(client, reservation.requestId);
            const live = await sumLiveRemaining(client, reservation.companyId);
            const held = await openReservedTotal(client, reservation.companyId, { excludeRequestId: reservation.requestId });
            const balanceAfter = live - held;

            await insertLedger(client, {
                companyId: reservation.companyId,
                userId: reservation.userId,
                requestId: reservation.requestId,
                entryType,
                workflow: reservation.workflow,
                model: actual.model ?? null,
                ...tokensOf(actual.usage),
                deltaMicrocredits: reserved - charged,
                balanceAfterMicrocredits: balanceAfter,
                metadata,
                shadow,
                settled: true,
            });
            if (account) await updateCachedBalance(client, reservation.companyId, live);
            return { chargedMicrocredits: charged, balanceAfterMicrocredits: balanceAfter };
        });
        logLine(reservation, entryType, { charged: result.chargedMicrocredits, balance: result.balanceAfterMicrocredits, model: actual.model, tokens: tokenText });
        return result;
    } catch (err) {
        warnUnavailable(entryType, err);
        logLine(reservation, entryType, { charged, model: actual.model, tokens: tokenText, persisted: false });
        return { chargedMicrocredits: charged, balanceAfterMicrocredits: 0 };
    }
}

export function settleCredits(reservation: CreditReservation, actual: SettleActual): Promise<SettleResult> {
    return closeReservation(reservation, 'settle', actual);
}

export async function releaseReservation(reservation: CreditReservation): Promise<void> {
    await closeReservation(reservation, 'release', {});
}

/** Idempotent on `idempotency_key`: writes the grant, a `grant` ledger row and bumps the cached balance. */
export const grantCredits: GrantCreditsFn = async (input: GrantCreditsInput) => {
    if (!Number.isFinite(input.microcredits) || input.microcredits <= 0) {
        throw new Error(`grantCredits: microcredits must be a positive number (got ${input.microcredits})`);
    }
    return withTransaction(async (client) => {
        const account = await lockAccount(client, input.companyId);
        const grant = await insertGrant(client, {
            companyId: input.companyId,
            sourceType: input.sourceType,
            idempotencyKey: input.idempotencyKey,
            microcredits: input.microcredits,
            expiresAt: input.expiresAt,
            invoiceId: input.invoiceId ?? null,
        });
        if (!grant) return { granted: false, grantId: null };
        const live = await sumLiveRemaining(client, input.companyId);
        const held = await openReservedTotal(client, input.companyId);
        await insertLedger(client, {
            companyId: input.companyId,
            userId: input.userId ?? null,
            requestId: grant.id,
            entryType: 'grant',
            workflow: null,
            deltaMicrocredits: grant.initial_microcredits,
            balanceAfterMicrocredits: live - held,
            metadata: { ...(input.metadata ?? {}), sourceType: input.sourceType, idempotencyKey: input.idempotencyKey, expiresAt: input.expiresAt },
            shadow: false,
            settled: true,
        });
        if (account) await updateCachedBalance(client, input.companyId, live);
        console.log(`[ai-credits] grant source=${input.sourceType} microcredits=${grant.initial_microcredits} company=${input.companyId} key=${input.idempotencyKey}`);
        return { granted: true, grantId: grant.id };
    });
};

export async function getCreditBalance(companyId: string): Promise<CreditBalance> {
    const [account, grants, reserved] = await Promise.all([
        findAccount(companyId),
        liveGrantsNoLock(companyId),
        openReservedTotalNoLock(companyId),
    ]);
    let trial = 0, included = 0, purchased = 0;
    let includedExpiresAt: string | null = null;
    for (const g of grants) {
        if (g.source_type === 'trial') trial += g.remaining_microcredits;
        else if (g.source_type === 'plan_monthly') {
            included += g.remaining_microcredits;
            // Grants come back soonest-expiry first, so the first one is the next reset.
            if (includedExpiresAt === null && g.expires_at) includedExpiresAt = g.expires_at;
        } else purchased += g.remaining_microcredits;
    }
    const total = trial + included + purchased;
    const includedMonthly = account?.included_monthly_microcredits ?? 0;
    return {
        availableMicrocredits: total - reserved,
        reservedMicrocredits: reserved,
        trialRemainingMicrocredits: trial,
        includedRemainingMicrocredits: included,
        purchasedRemainingMicrocredits: purchased,
        includedMonthlyMicrocredits: includedMonthly,
        lowCredit: isLowCredit(total - reserved, includedMonthly),
        // Paid plans reset with the subscription period; enterprise allowances
        // (no period on the row) reset when their monthly grant expires.
        nextResetAt: account?.current_period_end ?? includedExpiresAt,
    };
}

function toLedgerEntry(row: LedgerRow & { user_name: string | null }): CreditLedgerEntry {
    return {
        id: row.id,
        createdAt: row.created_at,
        entryType: row.entry_type,
        workflow: row.workflow,
        model: row.model,
        userId: row.user_id,
        userName: row.user_name,
        deltaMicrocredits: row.delta_microcredits,
        balanceAfterMicrocredits: row.balance_after_microcredits,
        inputTokens: row.input_tokens,
        outputTokens: row.output_tokens,
        cacheReadTokens: row.cache_read_tokens,
        cacheWriteTokens: row.cache_write_tokens,
    };
}

export async function getUsageBreakdown(companyId: string, periodStart: string, periodEnd: string): Promise<CreditUsageBreakdown> {
    const [byWorkflow, byUser, byDay, ledger] = await Promise.all([
        usageByWorkflow(companyId, periodStart, periodEnd),
        usageByUser(companyId, periodStart, periodEnd),
        usageByDay(companyId, periodStart, periodEnd),
        recentLedger(companyId, periodStart, periodEnd, 200),
    ]);
    return {
        periodStart,
        periodEnd,
        totalMicrocredits: byWorkflow.reduce((s, r) => s + r.microcredits, 0),
        byWorkflow,
        byUser: byUser.map(r => ({ userId: r.user_id, userName: r.user_name, microcredits: r.microcredits, calls: r.calls })),
        byDay,
        ledger: ledger.map(toLedgerEntry),
    };
}

/** Releases reservations left open by Lambdas that died mid-call. Returns how many were closed. */
export async function reapStaleReservations(olderThanMinutes: number = STALE_RESERVATION_MINUTES): Promise<number> {
    const rows = await openReservations(olderThanMinutes);
    let released = 0;
    for (const row of rows) {
        const reservation: CreditReservation = {
            requestId: row.request_id,
            companyId: row.company_id,
            userId: row.user_id,
            workflow: (row.workflow ?? 'ai_chat') as AiWorkflow,
            reservedMicrocredits: -row.delta_microcredits,
            shadow: row.shadow,
            createdAt: row.created_at,
        };
        await closeReservation(reservation, 'release', { metadata: { reaped: true, olderThanMinutes } });
        released += 1;
    }
    if (released) console.log(`[ai-credits] reaped ${released} stale reservation(s) older than ${olderThanMinutes} min`);
    return released;
}

/** Zeroes grants past their expiry and writes one `expire` ledger row per grant. Returns the grant count. */
export async function expireLapsedGrants(asOf: Date = new Date()): Promise<number> {
    try {
        return await withTransaction(async (client) => {
            const expired = await expireGrants(client, asOf);
            const companies = new Set(expired.map(e => e.companyId));
            for (const companyId of companies) {
                const account = await lockAccount(client, companyId);
                const live = await sumLiveRemaining(client, companyId, asOf);
                const held = await openReservedTotal(client, companyId);
                for (const e of expired.filter(x => x.companyId === companyId)) {
                    await insertLedger(client, {
                        companyId,
                        userId: null,
                        requestId: randomUUID(),
                        entryType: 'expire',
                        workflow: null,
                        deltaMicrocredits: -e.expiredMicrocredits,
                        balanceAfterMicrocredits: live - held,
                        metadata: { grantId: e.grantId, sourceType: e.sourceType, asOf: asOf.toISOString() },
                        shadow: false,
                        settled: true,
                    });
                }
                if (account) await updateCachedBalance(client, companyId, live);
            }
            if (expired.length) console.log(`[ai-credits] expired ${expired.length} grant(s) across ${companies.size} compan${companies.size === 1 ? 'y' : 'ies'}`);
            return expired.length;
        });
    } catch (err) {
        if (isMissingTable(err)) return 0;
        throw err;
    }
}

/** cached_microcredit_balance = SUM(remaining) of live grants, for every account. Returns rows changed. */
export function reconcileCachedBalances(): Promise<number> {
    return reconcileCachedBalancesSql();
}

interface MeterState {
    rawUsd: number;
    extraMicrocredits: number;
    usage: TokenUsage | null;
    model: string | null;
    models: Map<string, number>;
}

function createMeter(reservation: CreditReservation): { meter: CreditMeter; state: MeterState } {
    const state: MeterState = { rawUsd: 0, extraMicrocredits: 0, usage: null, model: null, models: new Map() };
    const meter: CreditMeter = {
        reservation,
        usage(model: string, usage: TokenUsage) {
            state.rawUsd += rawCostUsd(model, usage);
            state.usage = state.usage ? sumUsage(state.usage, usage) : { ...usage };
            state.models.set(model, (state.models.get(model) ?? 0) + (usage.inputTokens || 0) + (usage.outputTokens || 0));
            // Report the model that carried most of the tokens.
            let top: string | null = null, topTokens = -1;
            for (const [m, t] of state.models) if (t > topTokens) { top = m; topTokens = t; }
            state.model = top;
        },
        addMicrocredits(n: number) {
            if (Number.isFinite(n) && n > 0) state.extraMicrocredits += n;
        },
    };
    return { meter, state };
}

function meterTotal(state: MeterState): SettleActual {
    const metered = state.usage ? microcreditsForUsd(state.rawUsd) : 0;
    const flat = Math.round(state.extraMicrocredits);
    const microcredits = state.usage || flat > 0 ? metered + flat : 0;
    return {
        model: state.model ?? undefined,
        usage: state.usage ?? undefined,
        microcredits,
        metadata: { rawUsd: Math.round(state.rawUsd * 1e6) / 1e6, models: Array.from(state.models.keys()) },
    };
}

/**
 * Run `fn` against an existing reservation and settle it in `finally`, even
 * when `fn` throws or the client has gone away. Used directly by handlers
 * that must reserve before they start streaming (ai-parse); everything else
 * goes through `withAiCredits`.
 */
export async function withReservation<T>(reservation: CreditReservation, fn: (meter: CreditMeter) => Promise<T>): Promise<T> {
    const { meter, state } = createMeter(reservation);
    try {
        return await fn(meter);
    } finally {
        await settleCredits(reservation, meterTotal(state)).catch(err => warnUnavailable('settle', err));
    }
}

/** Reserve → run → settle (in finally, even on throw/disconnect). Throws AiCreditsError when refused. */
export async function withAiCredits<T>(input: ReserveInput, fn: (meter: CreditMeter) => Promise<T>): Promise<T> {
    const reserved = await reserveCredits(input);
    if (!reserved.ok) throw new AiCreditsError(reserved.body);
    return withReservation(reserved.reservation, fn);
}

export function billingErrorResponse(err: AiCreditsError): { statusCode: 402; headers: Record<string, string>; body: string } {
    return {
        statusCode: 402,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(err.body),
    };
}

/** Reads Anthropic's `usage` block into the shared shape; null when absent. */
export function anthropicUsage(payload: unknown): TokenUsage | null {
    const u = (payload as { usage?: Record<string, unknown> } | null)?.usage;
    if (!u || typeof u !== 'object') return null;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return {
        inputTokens: n(u.input_tokens),
        outputTokens: n(u.output_tokens),
        cacheReadTokens: n(u.cache_read_input_tokens),
        cacheWriteTokens: n(u.cache_creation_input_tokens),
    };
}
