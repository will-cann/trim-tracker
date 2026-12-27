import { sql } from './db';
import type { Role } from './auth';
import { getCreditBalance, getUsageBreakdown, grantCredits } from './aiCredits';
import {
    countAssignedMetrcSeats,
    findBillingAccount,
    findBillingAccountByCustomer,
    findBillingAccountBySubscription,
    insertBillingAccount,
    listBillingAccounts,
    listInvoices,
    listMetrcWriters,
    markWebhookEvent,
    recordWebhookEvent,
    updateBillingAccount,
    upsertInvoice,
    type BillingAccountPatch,
    type BillingAccountRow,
    type BillingInvoiceRow,
} from './billingStore';
import { defaultPaymentProvider, providerConfigured } from './payments';
import {
    CREDIT_PACKS,
    ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS,
    GRACE_PERIOD_DAYS,
    INCLUDED_MONTHLY_MICROCREDITS,
    PLANS,
    TOPUP_EXPIRY_MONTHS,
    TRIAL_DAYS,
    TRIAL_MICROCREDITS,
    isLowCredit,
    type PlanCode,
} from '../../../shared/billing/plans';
import type {
    AutoReloadConfig,
    BillingEnforcement,
    BillingErrorBody,
    BillingErrorCode,
    BillingInvoiceDto,
    BillingStatus,
    CreditBalance,
    CreditUsageBreakdown,
    GrantCreditsFn,
    MetrcSeatSummary,
    NormalizedBillingEvent,
    SubscriptionStatus,
} from '../../../shared/billing/types';

/**
 * Billing rules: trial provisioning, the workspace gate, status for the UI,
 * and turning provider-neutral webhook events into account state. Database
 * access is in billingStore.ts (WS-A); the AI credit ledger is in
 * aiCredits.ts (WS-B) and reached through `BillingDeps.grantCredits` /
 * `creditEngine()` so this module can be tested with a fake ledger.
 *
 * Shadow mode (plan §0.6): nothing is refused unless BILLING_SHADOW_MODE=false
 * (and, under DEV_BYPASS_AUTH, DEV_ENFORCE_BILLING=true). Non-self_serve
 * accounts and companies without a billing row are never refused either.
 */

export const UPGRADE_PATH = '/settings?section=billing';
const DAY_MS = 86_400_000;

export interface BillingDeps { grantCredits: GrantCreditsFn; }

export type WorkspaceGate =
    | { ok: true; account: BillingAccountRow | null; enforcement: BillingEnforcement }
    | { ok: false; statusCode: 402; body: BillingErrorBody };

// ---------------------------------------------------------------------------
// Small helpers shared by the billing handlers
// ---------------------------------------------------------------------------

export function isBillingShadowMode(env: NodeJS.ProcessEnv = process.env): boolean {
    if (env.BILLING_SHADOW_MODE !== 'false') return true;
    return env.DEV_BYPASS_AUTH === 'true' && env.DEV_ENFORCE_BILLING !== 'true';
}

export function jsonResponse(statusCode: number, payload: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
}

/** Where checkout success/cancel and portal return URLs point. Netlify sets URL / DEPLOY_PRIME_URL / CONTEXT. */
export function appBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
    const context = env.CONTEXT;
    const preferPreview = context !== undefined && context !== 'production';
    const candidates = preferPreview
        ? [env.DEPLOY_PRIME_URL, env.URL, env.APP_BASE_URL]
        : [env.URL, env.APP_BASE_URL, env.DEPLOY_PRIME_URL];
    const base = candidates.find(v => typeof v === 'string' && /^https?:\/\//.test(v)) ?? 'http://localhost:8888';
    return base.replace(/\/+$/, '');
}

export function billingErrorBody(code: BillingErrorCode, error: string, account: BillingAccountRow | null, extra: Partial<NonNullable<BillingErrorBody['billing']>> = {}): BillingErrorBody {
    return {
        error,
        code,
        billing: {
            subscriptionStatus: account?.subscription_status ?? 'active',
            trialEndsAt: account?.trial_ends_at ?? null,
            ...extra,
        },
        upgradePath: UPGRADE_PATH,
    };
}

export const canManageBilling = (role: Role | string): boolean => role === 'admin' || role === 'director';

export function trialDaysLeft(trialEndsAt: string | null, now: Date = new Date()): number | null {
    if (!trialEndsAt) return null;
    const ends = Date.parse(trialEndsAt);
    if (!Number.isFinite(ends)) return null;
    return Math.max(0, Math.ceil((ends - now.getTime()) / DAY_MS));
}

const addMonths = (from: Date, months: number): Date => {
    const d = new Date(from);
    d.setUTCMonth(d.getUTCMonth() + months);
    return d;
};

// ---------------------------------------------------------------------------
// Enforcement
// ---------------------------------------------------------------------------

type Block = { blocked: false } | { blocked: true; code: BillingErrorCode; error: string };

/** What enforcement would do to this account right now, ignoring shadow mode. */
export function workspaceBlock(account: BillingAccountRow | null, now: Date = new Date()): Block {
    if (!account || account.billing_mode !== 'self_serve') return { blocked: false };
    const t = now.getTime();
    switch (account.subscription_status) {
        case 'active':
            return { blocked: false };
        case 'trialing': {
            const ends = account.trial_ends_at ? Date.parse(account.trial_ends_at) : NaN;
            const hasPaymentMethod = Boolean(account.provider_payment_method_token || account.payment_method_summary);
            if (Number.isFinite(ends) && ends < t && !hasPaymentMethod) {
                return { blocked: true, code: 'TRIAL_EXPIRED', error: 'Your 14-day trial has ended. The workspace is read-only until a director activates it in Settings → Billing.' };
            }
            return { blocked: false };
        }
        case 'past_due': {
            const grace = account.grace_period_ends_at ? Date.parse(account.grace_period_ends_at) : NaN;
            if (Number.isFinite(grace) && grace < t) {
                return { blocked: true, code: 'SUBSCRIPTION_INACTIVE', error: 'The last payment for this workspace failed and the grace period has ended. Update the payment method in Settings → Billing to continue.' };
            }
            return { blocked: false };
        }
        case 'trial_expired':
            return { blocked: true, code: 'TRIAL_EXPIRED', error: 'Your 14-day trial has ended. The workspace is read-only until a director activates it in Settings → Billing.' };
        case 'unpaid':
        case 'canceled':
            return { blocked: true, code: 'SUBSCRIPTION_INACTIVE', error: `This workspace's subscription is ${account.subscription_status === 'unpaid' ? 'unpaid' : 'canceled'}. Reactivate it in Settings → Billing to continue.` };
        default:
            return { blocked: false };
    }
}

export function enforcementFor(account: BillingAccountRow | null, now: Date = new Date()): BillingEnforcement {
    const shadowMode = isBillingShadowMode();
    const allowed = shadowMode || !workspaceBlock(account, now).blocked;
    return { shadowMode, writesAllowed: allowed, aiAllowed: allowed, metrcMutationsAllowed: allowed };
}

/**
 * The workspace gate. trialing / active / past_due-in-grace pass; trial_expired,
 * unpaid, canceled and past_due-after-grace refuse writes with a 402 body.
 * Reads (`write: false`) always pass, as do shadow mode, non-self_serve
 * accounts and companies with no billing row.
 */
export async function assertWorkspaceActive(companyId: string, opts: { write?: boolean } = {}): Promise<WorkspaceGate> {
    const write = opts.write ?? true;
    const account = await findBillingAccount(companyId);
    const enforcement = enforcementFor(account);
    const block = workspaceBlock(account);
    if (!write || !block.blocked) return { ok: true, account, enforcement };
    if (enforcement.shadowMode) {
        console.log(`[billing] shadow: would refuse write for company=${companyId} status=${account?.subscription_status} code=${block.code}`);
        return { ok: true, account, enforcement };
    }
    return { ok: false, statusCode: 402, body: billingErrorBody(block.code, block.error, account) };
}

// ---------------------------------------------------------------------------
// Provisioning
// ---------------------------------------------------------------------------

const TRIAL_GRANTED_KEY = 'trialGrantedAt';
/** Set when provisioning withheld the starter credits (disposable email) so the daily backfill leaves the row alone too. */
const TRIAL_WITHHELD_KEY = 'trialCreditsWithheld';
const ENTERPRISE_GRANT_MONTH_KEY = 'enterpriseGrantMonth';

/** Billed outside the app: the migration-072 backfill (`grandfathered`), `enterprise_manual` and `internal` rows. */
export const isEnterpriseAccount = (account: BillingAccountRow): boolean =>
    account.billing_mode !== 'self_serve' || account.plan_code === 'enterprise';

/** `YYYY-MM` in UTC — the period key for enterprise monthly grants. */
export const utcMonthKey = (d: Date): string => d.toISOString().slice(0, 7);
const startOfNextUtcMonth = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));

export interface IncludedCreditsResult { account: BillingAccountRow; starterGranted: boolean; enterpriseGranted: boolean; }

/**
 * The 500 starter credits for a trialing self-serve account, once (ledger key
 * `trial:<companyId>`; `provider_metadata.trialGrantedAt` remembers it so a
 * grant that failed after the insert is retried on the next call instead of
 * lost). Expires with the trial.
 */
export async function ensureStarterCredits(account: BillingAccountRow, deps: BillingDeps): Promise<{ account: BillingAccountRow; granted: boolean }> {
    if (account.billing_mode !== 'self_serve' || account.subscription_status !== 'trialing' || account.provider_metadata[TRIAL_GRANTED_KEY] || account.provider_metadata[TRIAL_WITHHELD_KEY]) {
        return { account, granted: false };
    }
    const result = await deps.grantCredits({
        companyId: account.company_id,
        sourceType: 'trial',
        microcredits: TRIAL_MICROCREDITS,
        idempotencyKey: `trial:${account.company_id}`,
        expiresAt: account.trial_ends_at,
        metadata: { reason: 'trial_start' },
    });
    const next = await updateBillingAccount(account.company_id, {
        provider_metadata: { ...account.provider_metadata, [TRIAL_GRANTED_KEY]: new Date().toISOString(), trialGrantId: result.grantId },
    });
    console.log(`[billing] trial credits company=${account.company_id} granted=${result.granted}`);
    return { account: next, granted: result.granted };
}

/**
 * The monthly allowance for a workspace billed outside the app
 * (`ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS`): one `plan_monthly` grant per
 * UTC calendar month, keyed `ent:<companyId>:<YYYY-MM>` and expiring when the
 * next month starts, so the balance resets like a paid plan's does. Also pins
 * `included_monthly_microcredits` so the "x / 5,000" label and the low-credit
 * threshold agree with the grant.
 */
export async function ensureEnterpriseCredits(account: BillingAccountRow, deps: BillingDeps, now: Date = new Date()): Promise<{ account: BillingAccountRow; granted: boolean }> {
    if (!isEnterpriseAccount(account)) return { account, granted: false };
    const month = utcMonthKey(now);
    const patch: BillingAccountPatch = {};
    if (account.included_monthly_microcredits !== ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS) patch.included_monthly_microcredits = ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS;
    let granted = false;
    if (account.provider_metadata[ENTERPRISE_GRANT_MONTH_KEY] !== month) {
        const result = await deps.grantCredits({
            companyId: account.company_id,
            sourceType: 'plan_monthly',
            microcredits: ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS,
            idempotencyKey: `ent:${account.company_id}:${month}`,
            expiresAt: startOfNextUtcMonth(now).toISOString(),
            metadata: { reason: 'enterprise_monthly', month },
        });
        granted = result.granted;
        patch.provider_metadata = { ...account.provider_metadata, [ENTERPRISE_GRANT_MONTH_KEY]: month };
        console.log(`[billing] enterprise monthly credits company=${account.company_id} month=${month} granted=${result.granted}`);
    }
    if (!Object.keys(patch).length) return { account, granted: false };
    return { account: await updateBillingAccount(account.company_id, patch), granted };
}

/**
 * Whatever included credits this account is owed right now: the starter grant
 * for a trial, the current month's allowance for an enterprise account.
 * Idempotent, so it runs at provisioning, from the daily pass (which is the
 * backfill for rows created before these rules) and when billing-status is
 * read, so a fix reaches an open workspace without waiting for the cron.
 */
export async function ensureIncludedCredits(account: BillingAccountRow, deps: BillingDeps, now: Date = new Date()): Promise<IncludedCreditsResult> {
    const starter = await ensureStarterCredits(account, deps);
    const enterprise = await ensureEnterpriseCredits(starter.account, deps, now);
    return { account: enterprise.account, starterGranted: starter.granted, enterpriseGranted: enterprise.granted };
}

/**
 * Create the billing row for a company on first sign-in (WS-G calls this from
 * auth.ts; billing-checkout calls it for a company that somehow has none). A
 * new self-serve row is `trialing` for TRIAL_DAYS and receives the starter
 * credits straight away; `withholdStarterCredits` (a reason, e.g. a disposable
 * email domain) records the refusal in provider_metadata instead so neither
 * this call nor the daily backfill grants them.
 */
export async function ensureBillingAccount(companyId: string, opts: { billingEmail?: string | null; withholdStarterCredits?: string | null } = {}, deps: BillingDeps): Promise<BillingAccountRow> {
    let account = await findBillingAccount(companyId);
    if (!account) {
        const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * DAY_MS).toISOString();
        account = await insertBillingAccount({
            companyId,
            billingMode: 'self_serve',
            planCode: 'trial',
            subscriptionStatus: 'trialing',
            trialEndsAt,
            billingEmail: opts.billingEmail ?? null,
            paymentProvider: defaultPaymentProvider(),
        });
        console.log(`[billing] provisioned trialing account company=${companyId} trialEndsAt=${trialEndsAt} starterCredits=${opts.withholdStarterCredits ? `withheld (${opts.withholdStarterCredits})` : 'yes'}`);
    }
    if (opts.withholdStarterCredits) {
        if (!account.provider_metadata[TRIAL_GRANTED_KEY] && !account.provider_metadata[TRIAL_WITHHELD_KEY]) {
            account = await updateBillingAccount(companyId, { provider_metadata: { ...account.provider_metadata, [TRIAL_WITHHELD_KEY]: opts.withholdStarterCredits } });
        }
        return account;
    }
    return (await ensureStarterCredits(account, deps)).account;
}

// ---------------------------------------------------------------------------
// Credit engine seam (WS-B's utils/aiCredits.ts)
// ---------------------------------------------------------------------------

export interface CreditEngine {
    grantCredits: GrantCreditsFn;
    getCreditBalance(companyId: string): Promise<CreditBalance>;
    getUsageBreakdown(companyId: string, periodStart: string, periodEnd: string): Promise<CreditUsageBreakdown>;
    /** False for a test double that has no ledger. */
    available: boolean;
}

/** Balance from the cached column only — what the UI sees when the ledger read fails. */
export function fallbackCreditBalance(account: BillingAccountRow | null): CreditBalance {
    const included = account?.included_monthly_microcredits || INCLUDED_MONTHLY_MICROCREDITS;
    const available = Math.max(0, account?.cached_microcredit_balance ?? 0);
    return {
        availableMicrocredits: available,
        reservedMicrocredits: 0,
        trialRemainingMicrocredits: account?.subscription_status === 'trialing' ? available : 0,
        includedRemainingMicrocredits: account?.subscription_status === 'trialing' ? 0 : available,
        purchasedRemainingMicrocredits: 0,
        includedMonthlyMicrocredits: included,
        lowCredit: isLowCredit(available, included),
        nextResetAt: account?.current_period_end ?? null,
    };
}

/** The ledger engine (utils/aiCredits, WS-B). `setCreditEngine` swaps it for tests. */
const ledgerEngine: CreditEngine = { grantCredits, getCreditBalance, getUsageBreakdown, available: true };

let engine: CreditEngine = ledgerEngine;

export function creditEngine(): CreditEngine {
    return engine;
}

export function setCreditEngine(next: CreditEngine | null): void {
    engine = next ?? ledgerEngine;
}

// ---------------------------------------------------------------------------
// Status for the UI
// ---------------------------------------------------------------------------

export function autoReloadConfigFor(account: BillingAccountRow | null): AutoReloadConfig {
    return {
        enabled: Boolean(account?.auto_reload_enabled),
        thresholdMicrocredits: account?.auto_reload_threshold_microcredits ?? null,
        packCode: account?.auto_reload_pack_code ?? null,
        monthlyCapCents: account?.auto_reload_monthly_cap_cents ?? null,
        spentThisPeriodCents: account?.auto_reload_spent_period_cents ?? 0,
    };
}

export interface BillingStatusDeps {
    getCreditBalance: (companyId: string) => Promise<CreditBalance>;
    grantCredits?: GrantCreditsFn;
    /**
     * Creates the row when the company has none. Since migration 072 every
     * company has one, so a missing row means sign-up provisioning is still
     * in flight (or failed) — never a legacy tenant — and the read provisions
     * it rather than describing the company as billed outside the app.
     */
    provisionAccount?: () => Promise<BillingAccountRow | null>;
}

/**
 * The `BillingStatus` snapshot, or `null` when the company has no billing
 * row and none could be provisioned: the handler answers "still setting up"
 * and the client retries, so a fresh sign-up never sees the enterprise
 * defaults in the moment before its trial row lands.
 */
export async function getBillingStatus(
    companyId: string,
    ctx: { role: Role },
    deps: BillingStatusDeps,
): Promise<BillingStatus | null> {
    let account = await findBillingAccount(companyId);
    if (!account && deps.provisionAccount) {
        try {
            account = await deps.provisionAccount();
        } catch (err) {
            console.warn(`[billing] could not provision a billing row on status read for company=${companyId}:`, (err as Error).message);
        }
    }
    if (!account) return null;
    if (deps.grantCredits) {
        // Self-heal: a trial that never got its starter credits or an enterprise
        // row whose month has rolled over is topped up on read (idempotent, and
        // a no-op once the provider_metadata markers are set).
        try {
            account = (await ensureIncludedCredits(account, { grantCredits: deps.grantCredits })).account;
        } catch (err) {
            console.warn('[billing] could not top up included credits on status read:', (err as Error).message);
        }
    }
    const row = account;
    const [credits, assignedMetrcSeats] = await Promise.all([
        deps.getCreditBalance(companyId).catch(err => {
            console.warn('[billing] getCreditBalance failed; using cached balance:', (err as Error).message);
            return fallbackCreditBalance(row);
        }),
        countAssignedMetrcSeats(companyId),
    ]);
    const providerId = row.payment_provider;
    const status: SubscriptionStatus = row.subscription_status;
    return {
        companyId,
        billingMode: row.billing_mode,
        paymentProvider: providerId,
        planCode: row.plan_code,
        subscriptionStatus: status,
        trialEndsAt: row.trial_ends_at,
        trialDaysLeft: status === 'trialing' ? trialDaysLeft(row.trial_ends_at) : null,
        currentPeriodStart: row.current_period_start,
        currentPeriodEnd: row.current_period_end,
        cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
        basePriceCents: row.base_price_cents,
        metrcSeatPriceCents: row.metrc_seat_price_cents,
        paidMetrcSeats: row.paid_metrc_seats,
        assignedMetrcSeats,
        paymentMethod: row.payment_method_summary,
        billingEmail: row.billing_email,
        credits,
        autoReload: autoReloadConfigFor(row),
        enforcement: enforcementFor(row),
        canManage: canManageBilling(ctx.role),
        portalAvailable: Boolean(row.provider_customer_id) && (providerId === 'stripe' || providerId === 'mock'),
        checkoutAvailable: providerConfigured() && row.billing_mode === 'self_serve',
    };
}

export function invoiceDto(row: BillingInvoiceRow): BillingInvoiceDto {
    return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        invoiceNumber: row.invoice_number,
        subtotalCents: row.subtotal_cents,
        creditAppliedCents: row.credit_applied_cents,
        taxCents: row.tax_cents,
        totalCents: row.total_cents,
        lineItems: row.line_items ?? [],
        hostedInvoiceUrl: row.hosted_invoice_url,
        periodStart: row.period_start,
        periodEnd: row.period_end,
        paidAt: row.paid_at,
        createdAt: row.created_at,
        failureReason: row.failure_reason,
    };
}

// ---------------------------------------------------------------------------
// Metrc writer seats (summary shared by billing-metrc-seats and WS-D's UI)
// ---------------------------------------------------------------------------

/**
 * Whether the 15-minute Metrc mirror is paid for. With a resolvable Metrc
 * credential this is exactly `metrcAuthz.isMetrcSyncBillable` (the rule the
 * sync cron and Sync now apply). Without one there is nothing to sync, so the
 * answer is derived from the account alone. The Metrc modules are loaded
 * lazily because metrcAuthz imports this file for the workspace gate.
 */
export async function syncBillability(companyId: string, account: BillingAccountRow | null): Promise<{ ok: boolean; reason: string }> {
    try {
        const [{ resolveMetrcCredentials }, { isMetrcSyncBillable }] = await Promise.all([import('./metrcConnections'), import('./metrcAuthz')]);
        const creds = await resolveMetrcCredentials(companyId);
        if (creds) {
            const billable = await isMetrcSyncBillable(companyId, creds);
            return billable.ok ? { ok: true, reason: billable.reason } : { ok: false, reason: 'no_seat' };
        }
    } catch (err) {
        console.warn('[billing] could not resolve Metrc credentials for sync billability; using account only:', (err as Error).message);
    }
    if (account && account.billing_mode !== 'self_serve') return { ok: true, reason: 'grandfathered' };
    if (!account) return { ok: true, reason: 'grandfathered' };
    if (account.paid_metrc_seats >= 1) return { ok: true, reason: 'paid_seat' };
    const allowlisted = (process.env.MANIFEST_COMPANY_IDS || '').split(',').map(s => s.trim()).filter(Boolean).includes(companyId);
    if (allowlisted && process.env.T3_API_KEY) return { ok: true, reason: 'env_key' };
    const connection = await findConnectionSummaryForBilling(companyId);
    if (connection.companyConnection && !connection.companyConnectionRegisteredByUs) return { ok: true, reason: 'byo_key' };
    if (isBillingShadowMode()) return { ok: true, reason: 'shadow' };
    return { ok: false, reason: 'no_seat' };
}

export async function metrcSeatSummary(companyId: string, account: BillingAccountRow | null): Promise<MetrcSeatSummary> {
    const [writers, assignedSeats, connections, billable] = await Promise.all([
        listMetrcWriters(companyId),
        countAssignedMetrcSeats(companyId),
        findConnectionSummaryForBilling(companyId),
        syncBillability(companyId, account),
    ]);
    return {
        paidSeats: account?.paid_metrc_seats ?? 0,
        assignedSeats,
        seatPriceCents: account?.metrc_seat_price_cents ?? 2000,
        writers: writers.map(w => ({
            userId: w.user_id,
            name: w.name,
            email: w.email,
            role: w.role,
            grantedAt: w.metrc_seat_granted_at,
            hasPersonalConnection: connections.personalUserIds.has(w.user_id),
        })),
        syncBillable: billable.ok,
        syncBillableReason: billable.reason,
    };
}

// ---------------------------------------------------------------------------
// Webhook events → account state
// ---------------------------------------------------------------------------

const LAST_SUB_EVENT_KEY = 'lastSubscriptionEventAt';

async function resolveAccount(event: NormalizedBillingEvent): Promise<BillingAccountRow | null> {
    if (event.companyId) {
        const byCompany = await findBillingAccount(event.companyId);
        if (byCompany) return byCompany;
    }
    if (event.providerCustomerId) {
        const byCustomer = await findBillingAccountByCustomer(event.provider, event.providerCustomerId);
        if (byCustomer) return byCustomer;
    }
    if (event.providerSubscriptionId) {
        const bySubscription = await findBillingAccountBySubscription(event.provider, event.providerSubscriptionId);
        if (bySubscription) return bySubscription;
    }
    return null;
}

const planPatch = (planCode: PlanCode | undefined): BillingAccountPatch => {
    if (!planCode || planCode === 'trial' || planCode === 'enterprise') return planCode ? { plan_code: planCode } : {};
    const plan = PLANS[planCode];
    return { plan_code: planCode, base_price_cents: plan.priceCents, included_monthly_microcredits: plan.includedMonthlyMicrocredits };
};

/** Provider ids from the event that the account does not have yet (never overwrite a different customer). */
function providerIdPatch(account: BillingAccountRow, event: NormalizedBillingEvent): BillingAccountPatch {
    const patch: BillingAccountPatch = {};
    if (account.payment_provider !== event.provider) patch.payment_provider = event.provider;
    if (event.providerCustomerId && account.provider_customer_id !== event.providerCustomerId) patch.provider_customer_id = event.providerCustomerId;
    if (event.providerSubscriptionId && account.provider_subscription_id !== event.providerSubscriptionId) patch.provider_subscription_id = event.providerSubscriptionId;
    return patch;
}

function mergedItems(account: BillingAccountRow, items: Record<string, string> | undefined): Record<string, unknown> {
    const existing = (account.provider_metadata.items && typeof account.provider_metadata.items === 'object' ? account.provider_metadata.items : {}) as Record<string, string>;
    return items ? { ...existing, ...items } : existing;
}

function isStaleSubscriptionEvent(account: BillingAccountRow, event: NormalizedBillingEvent): boolean {
    const last = account.provider_metadata[LAST_SUB_EVENT_KEY];
    if (typeof last !== 'string') return false;
    const lastMs = Date.parse(last);
    const thisMs = Date.parse(event.occurredAt);
    return Number.isFinite(lastMs) && Number.isFinite(thisMs) && thisMs < lastMs;
}

async function applyCheckoutCompleted(account: BillingAccountRow, event: NormalizedBillingEvent, deps: BillingDeps): Promise<string | undefined> {
    const { data } = event;
    if (data.checkoutKind === 'credit_pack') {
        const pack = data.packCode ? CREDIT_PACKS[data.packCode] : undefined;
        if (!pack) return 'credit pack checkout without a known packCode';
        const sessionId = typeof (data.raw as { sessionId?: unknown } | undefined)?.sessionId === 'string' ? (data.raw as { sessionId: string }).sessionId : event.providerEventId;
        const grant = await deps.grantCredits({
            companyId: account.company_id,
            sourceType: 'topup_pack',
            microcredits: pack.microcredits,
            idempotencyKey: `cs:${sessionId}`,
            expiresAt: addMonths(new Date(event.occurredAt), TOPUP_EXPIRY_MONTHS).toISOString(),
            metadata: { packCode: pack.code, provider: event.provider, sessionId },
        });
        const idPatch = providerIdPatch(account, { ...event, providerSubscriptionId: null });
        if (Object.keys(idPatch).length) await updateBillingAccount(account.company_id, idPatch);
        console.log(`[billing] credit pack company=${account.company_id} pack=${pack.code} granted=${grant.granted}`);
        return undefined;
    }
    const patch: BillingAccountPatch = {
        ...providerIdPatch(account, event),
        ...planPatch(data.planCode),
        grace_period_ends_at: null,
    };
    if (data.subscriptionStatus === 'active' && account.subscription_status !== 'canceled') patch.subscription_status = 'active';
    if (typeof data.metrcSeatQuantity === 'number') patch.paid_metrc_seats = data.metrcSeatQuantity;
    if (data.currentPeriodStart) patch.current_period_start = data.currentPeriodStart;
    if (data.currentPeriodEnd) patch.current_period_end = data.currentPeriodEnd;
    if (data.providerItems) patch.provider_metadata = { ...account.provider_metadata, items: mergedItems(account, data.providerItems) };
    await updateBillingAccount(account.company_id, patch);
    return undefined;
}

async function applySubscriptionEvent(account: BillingAccountRow, event: NormalizedBillingEvent): Promise<string | undefined> {
    if (isStaleSubscriptionEvent(account, event)) return 'stale subscription event (newer one already applied)';
    const { data } = event;
    const patch: BillingAccountPatch = {
        ...providerIdPatch(account, event),
        ...planPatch(data.planCode),
        provider_metadata: { ...account.provider_metadata, items: mergedItems(account, data.providerItems), [LAST_SUB_EVENT_KEY]: event.occurredAt },
    };
    if (event.type === 'subscription_deleted') {
        patch.subscription_status = 'canceled';
        patch.paid_metrc_seats = 0;
        patch.cancel_at_period_end = false;
    } else {
        if (data.subscriptionStatus) {
            patch.subscription_status = data.subscriptionStatus;
            if (data.subscriptionStatus === 'active') patch.grace_period_ends_at = null;
        }
        if (typeof data.metrcSeatQuantity === 'number') patch.paid_metrc_seats = data.metrcSeatQuantity;
        if (typeof data.cancelAtPeriodEnd === 'boolean') patch.cancel_at_period_end = data.cancelAtPeriodEnd;
    }
    if (data.currentPeriodStart) patch.current_period_start = data.currentPeriodStart;
    if (data.currentPeriodEnd) patch.current_period_end = data.currentPeriodEnd;
    await updateBillingAccount(account.company_id, patch);
    return undefined;
}

async function applyInvoicePaid(account: BillingAccountRow, event: NormalizedBillingEvent, deps: BillingDeps): Promise<string | undefined> {
    const inv = event.data.invoice;
    if (!inv) return 'invoice_paid without invoice data';
    const row = await upsertInvoice({
        company_id: account.company_id,
        payment_provider: event.provider,
        provider_invoice_id: inv.providerInvoiceId,
        provider_charge_id: inv.providerChargeId,
        invoice_number: inv.invoiceNumber,
        kind: inv.kind,
        status: inv.status,
        subtotal_cents: inv.subtotalCents,
        credit_applied_cents: 0,
        tax_cents: inv.taxCents,
        total_cents: inv.totalCents,
        line_items: inv.lineItems,
        hosted_invoice_url: inv.hostedInvoiceUrl,
        attempt_count: inv.attemptCount ?? 0,
        next_retry_at: inv.nextRetryAt,
        failure_reason: null,
        period_start: inv.periodStart,
        period_end: inv.periodEnd,
        paid_at: inv.paidAt ?? event.occurredAt,
    });

    if (inv.kind === 'subscription') {
        const periodStart = event.data.currentPeriodStart ?? inv.periodStart ?? null;
        const periodEnd = event.data.currentPeriodEnd ?? inv.periodEnd ?? null;
        const patch: BillingAccountPatch = { ...providerIdPatch(account, event), grace_period_ends_at: null };
        if (account.subscription_status !== 'canceled') patch.subscription_status = 'active';
        if (periodStart) patch.current_period_start = periodStart;
        if (periodEnd) patch.current_period_end = periodEnd;
        if (periodStart && periodStart !== account.current_period_start) patch.auto_reload_spent_period_cents = 0;
        if (account.plan_code === 'trial' && event.data.planCode) Object.assign(patch, planPatch(event.data.planCode));
        await updateBillingAccount(account.company_id, patch);
        const grant = await deps.grantCredits({
            companyId: account.company_id,
            sourceType: 'plan_monthly',
            microcredits: account.included_monthly_microcredits || INCLUDED_MONTHLY_MICROCREDITS,
            idempotencyKey: `inv:${inv.providerInvoiceId}`,
            expiresAt: periodEnd,
            invoiceId: row.id,
            metadata: { provider: event.provider, invoiceNumber: inv.invoiceNumber },
        });
        console.log(`[billing] invoice paid company=${account.company_id} invoice=${inv.providerInvoiceId} monthly grant=${grant.granted}`);
        return undefined;
    }
    if (inv.kind === 'seat_proration') {
        const patch: BillingAccountPatch = { grace_period_ends_at: null };
        if (account.subscription_status === 'past_due') patch.subscription_status = 'active';
        await updateBillingAccount(account.company_id, patch);
    }
    return undefined;
}

async function applyInvoiceFailed(account: BillingAccountRow, event: NormalizedBillingEvent): Promise<string | undefined> {
    const inv = event.data.invoice;
    if (!inv) return 'invoice_payment_failed without invoice data';
    await upsertInvoice({
        company_id: account.company_id,
        payment_provider: event.provider,
        provider_invoice_id: inv.providerInvoiceId,
        provider_charge_id: inv.providerChargeId,
        invoice_number: inv.invoiceNumber,
        kind: inv.kind,
        status: 'failed',
        subtotal_cents: inv.subtotalCents,
        credit_applied_cents: 0,
        tax_cents: inv.taxCents,
        total_cents: inv.totalCents,
        line_items: inv.lineItems,
        hosted_invoice_url: inv.hostedInvoiceUrl,
        attempt_count: inv.attemptCount ?? 1,
        next_retry_at: inv.nextRetryAt,
        failure_reason: inv.failureReason ?? 'Payment failed',
        period_start: inv.periodStart,
        period_end: inv.periodEnd,
        paid_at: null,
    });
    if (inv.kind === 'subscription' || inv.kind === 'seat_proration') {
        if (account.subscription_status !== 'canceled') {
            const grace = account.grace_period_ends_at && Date.parse(account.grace_period_ends_at) > Date.now()
                ? account.grace_period_ends_at
                : new Date(Date.parse(event.occurredAt) + GRACE_PERIOD_DAYS * DAY_MS).toISOString();
            await updateBillingAccount(account.company_id, { ...providerIdPatch(account, event), subscription_status: 'past_due', grace_period_ends_at: grace });
        }
    }
    return undefined;
}

async function applyPaymentMethodUpdated(account: BillingAccountRow, event: NormalizedBillingEvent): Promise<string | undefined> {
    const patch: BillingAccountPatch = providerIdPatch(account, { ...event, providerSubscriptionId: null });
    if (event.data.paymentMethod !== undefined) patch.payment_method_summary = event.data.paymentMethod;
    if (event.data.paymentMethodToken) patch.provider_payment_method_token = event.data.paymentMethodToken;
    if (!Object.keys(patch).length) return 'payment method event carried nothing new';
    await updateBillingAccount(account.company_id, patch);
    return undefined;
}

async function applyChargeRefunded(account: BillingAccountRow, event: NormalizedBillingEvent): Promise<string | undefined> {
    const inv = event.data.invoice;
    if (!inv) return 'refund without an invoice; nothing to update';
    const existing = (await listInvoices(account.company_id, 500)).find(i => i.provider_invoice_id === inv.providerInvoiceId);
    if (!existing) return `refund for unknown invoice ${inv.providerInvoiceId}`;
    await upsertInvoice({ ...existing, status: inv.status === 'refunded' ? 'refunded' : existing.status, provider_charge_id: inv.providerChargeId ?? existing.provider_charge_id });
    return undefined;
}

/** A provider retry of an event whose last attempt failed must be processed again, not treated as a replay. */
async function webhookEventFailed(providerEventId: string): Promise<boolean> {
    try {
        const { rows } = await sql`SELECT status FROM payment_webhook_events WHERE provider_event_id = ${providerEventId}`;
        return rows[0]?.status === 'failed';
    } catch (err) {
        console.warn('[billing] could not read webhook event status:', (err as Error).message);
        return false;
    }
}

/**
 * Apply one provider-neutral event exactly once. payment_webhook_events is the
 * idempotency log: a replayed event id returns `duplicate` without touching
 * anything (unless the earlier attempt failed, in which case the retry runs).
 * Failures are recorded and rethrown so the provider retries.
 */
export async function applyBillingEvent(event: NormalizedBillingEvent, deps: BillingDeps): Promise<{ applied: boolean; reason?: string }> {
    if (event.type === 'ignored') return { applied: false, reason: 'ignored' };
    const seen = await recordWebhookEvent({ providerEventId: event.providerEventId, provider: event.provider, eventType: event.type, companyId: event.companyId });
    if (seen === 'duplicate' && !(await webhookEventFailed(event.providerEventId))) return { applied: false, reason: 'duplicate' };

    try {
        const account = await resolveAccount(event);
        if (!account) {
            await markWebhookEvent(event.providerEventId, 'ignored', 'no billing account matches this event');
            console.warn(`[billing] ${event.type} ${event.providerEventId}: no account for company=${event.companyId} customer=${event.providerCustomerId} subscription=${event.providerSubscriptionId}`);
            return { applied: false, reason: 'unknown_company' };
        }
        let skipped: string | undefined;
        switch (event.type) {
            case 'checkout_completed': skipped = await applyCheckoutCompleted(account, event, deps); break;
            case 'subscription_updated':
            case 'subscription_deleted': skipped = await applySubscriptionEvent(account, event); break;
            case 'invoice_paid': skipped = await applyInvoicePaid(account, event, deps); break;
            case 'invoice_payment_failed': skipped = await applyInvoiceFailed(account, event); break;
            case 'payment_method_updated': skipped = await applyPaymentMethodUpdated(account, event); break;
            case 'charge_refunded': skipped = await applyChargeRefunded(account, event); break;
        }
        if (skipped) {
            await markWebhookEvent(event.providerEventId, 'ignored', skipped);
            return { applied: false, reason: skipped };
        }
        await markWebhookEvent(event.providerEventId, 'processed');
        return { applied: true };
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await markWebhookEvent(event.providerEventId, 'failed', message).catch(e => console.error('[billing] could not mark webhook failed:', e));
        throw err;
    }
}

// ---------------------------------------------------------------------------
// Trials (daily runner)
// ---------------------------------------------------------------------------

/** trialing && trial_ends_at < asOf && no payment method → trial_expired. Returns how many flipped. */
export async function expireTrials(asOf: Date = new Date()): Promise<number> {
    const accounts = await listBillingAccounts({ subscriptionStatus: ['trialing'], billingMode: ['self_serve'] });
    let expired = 0;
    for (const account of accounts) {
        if (!account.trial_ends_at || Date.parse(account.trial_ends_at) >= asOf.getTime()) continue;
        if (account.provider_payment_method_token || account.payment_method_summary) continue;
        await updateBillingAccount(account.company_id, { subscription_status: 'trial_expired' });
        expired += 1;
        console.log(`[billing] trial expired company=${account.company_id} endedAt=${account.trial_ends_at}`);
    }
    return expired;
}

export type TrialReminderDay = 7 | 12 | 14;
const REMINDERS_KEY = 'trialReminders';

const remindersSent = (account: BillingAccountRow): number[] => {
    const v = account.provider_metadata[REMINDERS_KEY];
    return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [];
};

/** Which reminder (day 7 / 12 / 14 of the trial) each trialing account is due, skipping ones already sent. */
export async function trialReminderCandidates(asOf: Date = new Date()): Promise<Array<{ companyId: string; day: TrialReminderDay; billingEmail: string | null }>> {
    const accounts = await listBillingAccounts({ subscriptionStatus: ['trialing', 'trial_expired'], billingMode: ['self_serve'] });
    const out: Array<{ companyId: string; day: TrialReminderDay; billingEmail: string | null }> = [];
    for (const account of accounts) {
        if (!account.trial_ends_at) continue;
        const ends = Date.parse(account.trial_ends_at);
        if (!Number.isFinite(ends)) continue;
        const elapsedDays = Math.floor((asOf.getTime() - (ends - TRIAL_DAYS * DAY_MS)) / DAY_MS);
        let day: TrialReminderDay | null = elapsedDays >= 14 ? 14 : elapsedDays >= 12 ? 12 : elapsedDays >= 7 ? 7 : null;
        if (account.subscription_status === 'trial_expired' && day !== 14) day = null;
        if (day === null || remindersSent(account).includes(day)) continue;
        out.push({ companyId: account.company_id, day, billingEmail: account.billing_email });
    }
    return out;
}

export async function markTrialReminderSent(companyId: string, day: TrialReminderDay): Promise<void> {
    const account = await findBillingAccount(companyId);
    if (!account) return;
    const sent = Array.from(new Set([...remindersSent(account), day])).sort((a, b) => a - b);
    await updateBillingAccount(companyId, { provider_metadata: { ...account.provider_metadata, [REMINDERS_KEY]: sent } });
}

// ---------------------------------------------------------------------------
// Users (for handlers; one query, no rules)
// ---------------------------------------------------------------------------

export async function findCompanyUser(companyId: string, userId: string): Promise<{ id: string; email: string | null; name: string | null; role: string } | null> {
    const { rows } = await sql`SELECT id, email, name, role FROM users WHERE company_id = ${companyId} AND id = ${userId}`;
    const r = rows[0];
    return r ? { id: String(r.id), email: r.email ?? null, name: r.name ?? null, role: String(r.role ?? '') } : null;
}

export interface MetrcConnectionSummary {
    companyConnection: boolean;
    /** The company key was minted by T3 under NeuroCann's organisation (so NeuroCann pays its seat). */
    companyConnectionRegisteredByUs: boolean;
    personalUserIds: Set<string>;
}

const pgCode = (err: unknown) => (err as { code?: string } | null)?.code;

/**
 * Read-only peek at metrc_connections for the seat summary. Tolerates a
 * database without migration 070 (no table) or 074 (no scope / user_id /
 * t3_seat_registered columns yet).
 */
export async function findConnectionSummaryForBilling(companyId: string): Promise<MetrcConnectionSummary> {
    const none: MetrcConnectionSummary = { companyConnection: false, companyConnectionRegisteredByUs: false, personalUserIds: new Set() };
    try {
        const { rows } = await sql`SELECT scope, user_id, t3_seat_registered FROM metrc_connections WHERE company_id = ${companyId}`;
        const summary: MetrcConnectionSummary = { ...none, personalUserIds: new Set() };
        for (const r of rows as Array<{ scope?: string; user_id?: string | null; t3_seat_registered?: boolean }>) {
            if (r.scope === 'user' && r.user_id) summary.personalUserIds.add(String(r.user_id));
            else if (r.scope !== 'user') {
                summary.companyConnection = true;
                summary.companyConnectionRegisteredByUs = Boolean(r.t3_seat_registered);
            }
        }
        return summary;
    } catch (err) {
        if (pgCode(err) === '42P01') return none;
        if (pgCode(err) !== '42703') throw err;
    }
    try {
        const { rows } = await sql`SELECT id FROM metrc_connections WHERE company_id = ${companyId}`;
        return { ...none, companyConnection: rows.length > 0 };
    } catch (err) {
        if (pgCode(err) === '42P01') return none;
        throw err;
    }
}
