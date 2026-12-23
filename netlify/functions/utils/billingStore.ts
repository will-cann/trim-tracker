import type { PoolClient } from '@neondatabase/serverless';
import { sql } from './db';
import type { CreditPackCode, PlanCode } from '../../../shared/billing/plans';
import type {
    BillingInvoiceKind,
    BillingInvoiceStatus,
    BillingMode,
    PaymentMethodSummary,
    PaymentProviderId,
    SubscriptionStatus,
} from '../../../shared/billing/types';

/**
 * Database access for billing_accounts, billing_invoices, payment_webhook_events
 * (migration 072) and the Metrc writer seat columns on users (migration 074).
 * No billing rules live here — see utils/billing.ts (WS-C) and utils/aiCredits.ts
 * (WS-B) — so those can be tested with this module mocked and no database.
 *
 * Reads degrade to "no billing" (null / []) when the tables do not exist yet
 * (Postgres 42P01) so a deploy ahead of the migration never paywalls anyone;
 * writes still fail loudly. Functions that take part in a locked transaction
 * accept an optional `client` from `pool.connect()`.
 */

export interface BillingAccountRow {
    company_id: string;
    billing_mode: BillingMode;
    payment_provider: PaymentProviderId;
    provider_customer_id: string | null;
    provider_subscription_id: string | null;
    provider_payment_method_token: string | null;
    payment_method_summary: PaymentMethodSummary | null;
    provider_metadata: Record<string, unknown>;
    plan_code: PlanCode;
    subscription_status: SubscriptionStatus;
    base_price_cents: number;
    metrc_seat_price_cents: number;
    paid_metrc_seats: number;
    account_credit_cents: number;
    included_monthly_microcredits: number;
    cached_microcredit_balance: number;
    trial_ends_at: string | null;
    current_period_start: string | null;
    current_period_end: string | null;
    grace_period_ends_at: string | null;
    cancel_at_period_end: boolean;
    auto_reload_enabled: boolean;
    auto_reload_threshold_microcredits: number | null;
    auto_reload_pack_code: CreditPackCode | null;
    auto_reload_monthly_cap_cents: number | null;
    auto_reload_spent_period_cents: number;
    last_auto_reload_at: string | null;
    billing_email: string | null;
    created_at: string;
    updated_at: string;
}

export interface BillingInvoiceLineItem { description: string; quantity: number; unitCents: number; totalCents: number; }

export interface BillingInvoiceRow {
    id: string;
    company_id: string;
    payment_provider: PaymentProviderId;
    provider_invoice_id: string | null;
    provider_charge_id: string | null;
    invoice_number: string | null;
    kind: BillingInvoiceKind;
    status: BillingInvoiceStatus;
    subtotal_cents: number | null;
    credit_applied_cents: number;
    tax_cents: number;
    total_cents: number | null;
    line_items: BillingInvoiceLineItem[];
    hosted_invoice_url: string | null;
    attempt_count: number;
    next_retry_at: string | null;
    failure_reason: string | null;
    period_start: string | null;
    period_end: string | null;
    paid_at: string | null;
    created_at: string;
}

export type BillingAccountPatch = Partial<Pick<BillingAccountRow,
    'billing_mode' | 'payment_provider' | 'provider_customer_id' | 'provider_subscription_id' | 'provider_payment_method_token' |
    'payment_method_summary' | 'provider_metadata' | 'plan_code' | 'subscription_status' | 'base_price_cents' | 'metrc_seat_price_cents' |
    'paid_metrc_seats' | 'account_credit_cents' | 'included_monthly_microcredits' | 'cached_microcredit_balance' | 'trial_ends_at' |
    'current_period_start' | 'current_period_end' | 'grace_period_ends_at' | 'cancel_at_period_end' | 'auto_reload_enabled' |
    'auto_reload_threshold_microcredits' | 'auto_reload_pack_code' | 'auto_reload_monthly_cap_cents' | 'auto_reload_spent_period_cents' |
    'last_auto_reload_at' | 'billing_email'>>;

export interface MetrcWriterRow { user_id: string; name: string; email: string | null; role: string; metrc_seat_granted_at: string | null; }

// ---------------------------------------------------------------------------
// Query plumbing
// ---------------------------------------------------------------------------

type Queryable = Pick<PoolClient, 'query'>;

interface Query { strings: TemplateStringsArray; values: unknown[]; }

/** A trusted SQL fragment (column lists, casts) spliced into the query text instead of being bound. */
class Raw { constructor(readonly text: string) {} }
const raw = (text: string): Raw => new Raw(text);

/** Build a TemplateStringsArray at runtime; Neon requires `.raw`. */
function template(parts: string[]): TemplateStringsArray {
    const arr = [...parts] as unknown as { raw: readonly string[] } & string[];
    arr.raw = [...parts];
    return arr as unknown as TemplateStringsArray;
}

/**
 * Tagged template that keeps `${raw(...)}` fragments in the SQL text and binds
 * everything else as a parameter, so the same query can run through the Neon
 * HTTP tag (`sql`) or a pool client inside a transaction.
 */
function q(strings: TemplateStringsArray, ...values: unknown[]): Query {
    const parts: string[] = [strings[0]];
    const bound: unknown[] = [];
    values.forEach((value, i) => {
        if (value instanceof Raw) {
            parts[parts.length - 1] += value.text + strings[i + 1];
        } else {
            bound.push(value);
            parts.push(strings[i + 1]);
        }
    });
    return { strings: template(parts), values: bound };
}

async function run(client: Queryable | undefined, query: Query): Promise<{ rows: any[] }> {
    const { strings, values } = query;
    if (client) {
        const text = strings.reduce((acc, part, i) => (i === 0 ? part : `${acc}$${i}${part}`), '');
        const { rows } = await client.query(text, values);
        return { rows };
    }
    return sql(strings, ...values);
}

const isMissingTable = (err: unknown) => (err as { code?: string } | null)?.code === '42P01';
const isMissingColumn = (err: unknown) => (err as { code?: string } | null)?.code === '42703';
const warned = new Set<string>();
function missingSchema<T>(err: unknown, what: string, fallback: T): T {
    if (!isMissingTable(err) && !isMissingColumn(err)) throw err;
    if (!warned.has(what)) {
        warned.add(what);
        console.warn(`[billing] ${what} is not in this database yet; run migrations 072–074. Treating as no billing.`);
    }
    return fallback;
}

const iso = (v: unknown): string | null => {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return v.toISOString();
    return String(v);
};
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const json = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined) return fallback;
    if (typeof v === 'string') {
        try { return JSON.parse(v) as T; } catch { return fallback; }
    }
    return v as T;
};

const toAccountRow = (r: any): BillingAccountRow => ({
    company_id: String(r.company_id),
    billing_mode: r.billing_mode,
    payment_provider: r.payment_provider,
    provider_customer_id: r.provider_customer_id ?? null,
    provider_subscription_id: r.provider_subscription_id ?? null,
    provider_payment_method_token: r.provider_payment_method_token ?? null,
    payment_method_summary: json<PaymentMethodSummary | null>(r.payment_method_summary, null),
    provider_metadata: json<Record<string, unknown>>(r.provider_metadata, {}),
    plan_code: r.plan_code,
    subscription_status: r.subscription_status,
    base_price_cents: num(r.base_price_cents),
    metrc_seat_price_cents: num(r.metrc_seat_price_cents),
    paid_metrc_seats: num(r.paid_metrc_seats),
    account_credit_cents: num(r.account_credit_cents),
    included_monthly_microcredits: num(r.included_monthly_microcredits),
    cached_microcredit_balance: num(r.cached_microcredit_balance),
    trial_ends_at: iso(r.trial_ends_at),
    current_period_start: iso(r.current_period_start),
    current_period_end: iso(r.current_period_end),
    grace_period_ends_at: iso(r.grace_period_ends_at),
    cancel_at_period_end: Boolean(r.cancel_at_period_end),
    auto_reload_enabled: Boolean(r.auto_reload_enabled),
    auto_reload_threshold_microcredits: numOrNull(r.auto_reload_threshold_microcredits),
    auto_reload_pack_code: r.auto_reload_pack_code ?? null,
    auto_reload_monthly_cap_cents: numOrNull(r.auto_reload_monthly_cap_cents),
    auto_reload_spent_period_cents: num(r.auto_reload_spent_period_cents),
    last_auto_reload_at: iso(r.last_auto_reload_at),
    billing_email: r.billing_email ?? null,
    created_at: iso(r.created_at) ?? '',
    updated_at: iso(r.updated_at) ?? '',
});

const toInvoiceRow = (r: any): BillingInvoiceRow => ({
    id: String(r.id),
    company_id: String(r.company_id),
    payment_provider: r.payment_provider,
    provider_invoice_id: r.provider_invoice_id ?? null,
    provider_charge_id: r.provider_charge_id ?? null,
    invoice_number: r.invoice_number ?? null,
    kind: r.kind,
    status: r.status,
    subtotal_cents: numOrNull(r.subtotal_cents),
    credit_applied_cents: num(r.credit_applied_cents),
    tax_cents: num(r.tax_cents),
    total_cents: numOrNull(r.total_cents),
    line_items: json<BillingInvoiceLineItem[]>(r.line_items, []),
    hosted_invoice_url: r.hosted_invoice_url ?? null,
    attempt_count: num(r.attempt_count),
    next_retry_at: iso(r.next_retry_at),
    failure_reason: r.failure_reason ?? null,
    period_start: iso(r.period_start),
    period_end: iso(r.period_end),
    paid_at: iso(r.paid_at),
    created_at: iso(r.created_at) ?? '',
});

const ACCOUNT_COLUMNS = `company_id, billing_mode, payment_provider, provider_customer_id, provider_subscription_id,
       provider_payment_method_token, payment_method_summary, provider_metadata, plan_code, subscription_status,
       base_price_cents, metrc_seat_price_cents, paid_metrc_seats, account_credit_cents, included_monthly_microcredits,
       cached_microcredit_balance, trial_ends_at, current_period_start, current_period_end, grace_period_ends_at,
       cancel_at_period_end, auto_reload_enabled, auto_reload_threshold_microcredits, auto_reload_pack_code,
       auto_reload_monthly_cap_cents, auto_reload_spent_period_cents, last_auto_reload_at, billing_email, created_at, updated_at`;

const INVOICE_COLUMNS = `id, company_id, payment_provider, provider_invoice_id, provider_charge_id, invoice_number, kind, status,
       subtotal_cents, credit_applied_cents, tax_cents, total_cents, line_items, hosted_invoice_url, attempt_count,
       next_retry_at, failure_reason, period_start, period_end, paid_at, created_at`;

// ---------------------------------------------------------------------------
// billing_accounts
// ---------------------------------------------------------------------------

export async function findBillingAccount(companyId: string, client?: PoolClient): Promise<BillingAccountRow | null> {
    try {
        const { rows } = await run(client, q`SELECT ${raw(ACCOUNT_COLUMNS)} FROM billing_accounts WHERE company_id = ${companyId}`);
        return rows[0] ? toAccountRow(rows[0]) : null;
    } catch (err) {
        return missingSchema(err, 'billing_accounts', null);
    }
}

/** SELECT … FOR UPDATE inside the caller's transaction (reserve/settle/seat changes). */
export async function lockBillingAccount(companyId: string, client: PoolClient): Promise<BillingAccountRow | null> {
    try {
        const { rows } = await run(client, q`SELECT ${raw(ACCOUNT_COLUMNS)} FROM billing_accounts WHERE company_id = ${companyId} FOR UPDATE`);
        return rows[0] ? toAccountRow(rows[0]) : null;
    } catch (err) {
        return missingSchema(err, 'billing_accounts', null);
    }
}

export interface InsertBillingAccountInput {
    companyId: string;
    billingMode?: BillingMode;
    planCode?: PlanCode;
    subscriptionStatus?: SubscriptionStatus;
    trialEndsAt: string | null;
    billingEmail?: string | null;
    paymentProvider?: PaymentProviderId;
}

/** ON CONFLICT (company_id) DO NOTHING, then find — so a racing second login never errors or resets a row. */
export async function insertBillingAccount(input: InsertBillingAccountInput): Promise<BillingAccountRow> {
    const {
        companyId,
        billingMode = 'self_serve',
        planCode = 'trial',
        subscriptionStatus = 'trialing',
        trialEndsAt,
        billingEmail = null,
        paymentProvider = 'stripe',
    } = input;
    await sql`
        INSERT INTO billing_accounts (company_id, billing_mode, payment_provider, plan_code, subscription_status, trial_ends_at, billing_email)
        VALUES (${companyId}, ${billingMode}, ${paymentProvider}, ${planCode}, ${subscriptionStatus}, ${trialEndsAt}, ${billingEmail})
        ON CONFLICT (company_id) DO NOTHING
    `;
    const row = await findBillingAccount(companyId);
    if (!row) throw new Error(`billing_accounts row for ${companyId} missing after insert`);
    return row;
}

const PATCHABLE: ReadonlySet<keyof BillingAccountPatch> = new Set<keyof BillingAccountPatch>([
    'billing_mode', 'payment_provider', 'provider_customer_id', 'provider_subscription_id', 'provider_payment_method_token',
    'payment_method_summary', 'provider_metadata', 'plan_code', 'subscription_status', 'base_price_cents', 'metrc_seat_price_cents',
    'paid_metrc_seats', 'account_credit_cents', 'included_monthly_microcredits', 'cached_microcredit_balance', 'trial_ends_at',
    'current_period_start', 'current_period_end', 'grace_period_ends_at', 'cancel_at_period_end', 'auto_reload_enabled',
    'auto_reload_threshold_microcredits', 'auto_reload_pack_code', 'auto_reload_monthly_cap_cents', 'auto_reload_spent_period_cents',
    'last_auto_reload_at', 'billing_email',
]);
const JSONB_COLUMNS = new Set<keyof BillingAccountPatch>(['payment_method_summary', 'provider_metadata']);

export async function updateBillingAccount(companyId: string, patch: BillingAccountPatch, client?: PoolClient): Promise<BillingAccountRow> {
    const parts: string[] = ['UPDATE billing_accounts SET '];
    const values: unknown[] = [];
    for (const key of Object.keys(patch) as Array<keyof BillingAccountPatch>) {
        if (!PATCHABLE.has(key)) continue;
        const value = patch[key];
        if (value === undefined) continue;
        const jsonb = JSONB_COLUMNS.has(key);
        parts[parts.length - 1] += `${values.length === 0 ? '' : ', '}${key} = `;
        parts.push(jsonb ? '::jsonb' : '');
        values.push(jsonb && value !== null ? JSON.stringify(value) : value);
    }
    if (values.length === 0) {
        const existing = await findBillingAccount(companyId, client);
        if (!existing) throw new Error(`billing_accounts row for ${companyId} not found`);
        return existing;
    }
    parts[parts.length - 1] += ', updated_at = NOW() WHERE company_id = ';
    parts.push(` RETURNING ${ACCOUNT_COLUMNS}`);
    values.push(companyId);
    const { rows } = await run(client, { strings: template(parts), values });
    if (!rows[0]) throw new Error(`billing_accounts row for ${companyId} not found`);
    return toAccountRow(rows[0]);
}

export async function findBillingAccountByCustomer(provider: PaymentProviderId, providerCustomerId: string): Promise<BillingAccountRow | null> {
    try {
        const { rows } = await run(undefined, q`
            SELECT ${raw(ACCOUNT_COLUMNS)} FROM billing_accounts
             WHERE payment_provider = ${provider} AND provider_customer_id = ${providerCustomerId}
             LIMIT 1`);
        return rows[0] ? toAccountRow(rows[0]) : null;
    } catch (err) {
        return missingSchema(err, 'billing_accounts', null);
    }
}

export async function findBillingAccountBySubscription(provider: PaymentProviderId, providerSubscriptionId: string): Promise<BillingAccountRow | null> {
    try {
        const { rows } = await run(undefined, q`
            SELECT ${raw(ACCOUNT_COLUMNS)} FROM billing_accounts
             WHERE payment_provider = ${provider} AND provider_subscription_id = ${providerSubscriptionId}
             LIMIT 1`);
        return rows[0] ? toAccountRow(rows[0]) : null;
    } catch (err) {
        return missingSchema(err, 'billing_accounts', null);
    }
}

export interface ListBillingAccountsFilter { subscriptionStatus?: SubscriptionStatus[]; billingMode?: BillingMode[]; }

export async function listBillingAccounts(filter: ListBillingAccountsFilter = {}): Promise<BillingAccountRow[]> {
    const statuses = filter.subscriptionStatus ?? null;
    const modes = filter.billingMode ?? null;
    try {
        const { rows } = await run(undefined, q`
            SELECT ${raw(ACCOUNT_COLUMNS)} FROM billing_accounts
             WHERE (${statuses}::text[] IS NULL OR subscription_status = ANY(${statuses}::text[]))
               AND (${modes}::text[] IS NULL OR billing_mode = ANY(${modes}::text[]))
             ORDER BY created_at`);
        return rows.map(toAccountRow);
    } catch (err) {
        return missingSchema(err, 'billing_accounts', []);
    }
}

// ---------------------------------------------------------------------------
// billing_invoices
// ---------------------------------------------------------------------------

export type UpsertInvoiceInput = Omit<BillingInvoiceRow, 'id' | 'created_at'> & { id?: string };

/** ON CONFLICT (provider_invoice_id) DO UPDATE — webhooks may replay or arrive out of order. */
export async function upsertInvoice(input: UpsertInvoiceInput): Promise<BillingInvoiceRow> {
    const lineItems = JSON.stringify(input.line_items ?? []);
    const { rows } = await run(undefined, q`
        INSERT INTO billing_invoices (
            id, company_id, payment_provider, provider_invoice_id, provider_charge_id, invoice_number, kind, status,
            subtotal_cents, credit_applied_cents, tax_cents, total_cents, line_items, hosted_invoice_url,
            attempt_count, next_retry_at, failure_reason, period_start, period_end, paid_at
        ) VALUES (
            COALESCE(${input.id ?? null}::uuid, gen_random_uuid()), ${input.company_id}, ${input.payment_provider},
            ${input.provider_invoice_id}, ${input.provider_charge_id}, ${input.invoice_number}, ${input.kind}, ${input.status},
            ${input.subtotal_cents}, ${input.credit_applied_cents ?? 0}, ${input.tax_cents ?? 0}, ${input.total_cents},
            ${lineItems}::jsonb, ${input.hosted_invoice_url},
            ${input.attempt_count ?? 0}, ${input.next_retry_at}, ${input.failure_reason}, ${input.period_start}, ${input.period_end}, ${input.paid_at}
        )
        ON CONFLICT (provider_invoice_id) DO UPDATE SET
            provider_charge_id = EXCLUDED.provider_charge_id,
            invoice_number = COALESCE(EXCLUDED.invoice_number, billing_invoices.invoice_number),
            kind = EXCLUDED.kind,
            status = EXCLUDED.status,
            subtotal_cents = COALESCE(EXCLUDED.subtotal_cents, billing_invoices.subtotal_cents),
            credit_applied_cents = EXCLUDED.credit_applied_cents,
            tax_cents = EXCLUDED.tax_cents,
            total_cents = COALESCE(EXCLUDED.total_cents, billing_invoices.total_cents),
            line_items = EXCLUDED.line_items,
            hosted_invoice_url = COALESCE(EXCLUDED.hosted_invoice_url, billing_invoices.hosted_invoice_url),
            attempt_count = GREATEST(EXCLUDED.attempt_count, billing_invoices.attempt_count),
            next_retry_at = EXCLUDED.next_retry_at,
            failure_reason = EXCLUDED.failure_reason,
            period_start = COALESCE(EXCLUDED.period_start, billing_invoices.period_start),
            period_end = COALESCE(EXCLUDED.period_end, billing_invoices.period_end),
            paid_at = COALESCE(EXCLUDED.paid_at, billing_invoices.paid_at)
        RETURNING ${raw(INVOICE_COLUMNS)}
    `);
    return toInvoiceRow(rows[0]);
}

export async function listInvoices(companyId: string, limit = 50): Promise<BillingInvoiceRow[]> {
    const cap = Math.max(1, Math.min(500, Math.floor(limit)));
    try {
        const { rows } = await run(undefined, q`
            SELECT ${raw(INVOICE_COLUMNS)} FROM billing_invoices
             WHERE company_id = ${companyId}
             ORDER BY created_at DESC
             LIMIT ${cap}`);
        return rows.map(toInvoiceRow);
    } catch (err) {
        return missingSchema(err, 'billing_invoices', []);
    }
}

// ---------------------------------------------------------------------------
// payment_webhook_events
// ---------------------------------------------------------------------------

export interface RecordWebhookEventInput { providerEventId: string; provider: PaymentProviderId; eventType: string; companyId: string | null; }

/** INSERT … ON CONFLICT DO NOTHING RETURNING — 'duplicate' means this event was already seen (replay). */
export async function recordWebhookEvent(input: RecordWebhookEventInput): Promise<'new' | 'duplicate'> {
    const { rows } = await sql`
        INSERT INTO payment_webhook_events (provider_event_id, payment_provider, event_type, company_id, status)
        VALUES (${input.providerEventId}, ${input.provider}, ${input.eventType}, ${input.companyId}, 'received')
        ON CONFLICT (provider_event_id) DO NOTHING
        RETURNING provider_event_id
    `;
    return rows.length > 0 ? 'new' : 'duplicate';
}

export async function markWebhookEvent(providerEventId: string, status: 'processed' | 'failed' | 'ignored', error: string | null = null): Promise<void> {
    await sql`
        UPDATE payment_webhook_events
           SET status = ${status}, error = ${error}, processed_at = NOW()
         WHERE provider_event_id = ${providerEventId}
    `;
}

// ---------------------------------------------------------------------------
// Metrc writer seats (users.metrc_write_seat, migration 074)
// ---------------------------------------------------------------------------

export async function countAssignedMetrcSeats(companyId: string): Promise<number> {
    try {
        const { rows } = await sql`
            SELECT COUNT(*)::int AS n FROM users WHERE company_id = ${companyId} AND metrc_write_seat = TRUE
        `;
        return num(rows[0]?.n);
    } catch (err) {
        return missingSchema(err, 'users.metrc_write_seat', 0);
    }
}

export async function userHasMetrcSeat(companyId: string, userId: string): Promise<boolean> {
    try {
        const { rows } = await sql`
            SELECT metrc_write_seat FROM users WHERE company_id = ${companyId} AND id = ${userId}
        `;
        return Boolean(rows[0]?.metrc_write_seat);
    } catch (err) {
        return missingSchema(err, 'users.metrc_write_seat', false);
    }
}

export async function setUserMetrcSeat(companyId: string, userId: string, enabled: boolean, grantedBy: string | null): Promise<void> {
    if (enabled) {
        await sql`
            UPDATE users
               SET metrc_write_seat = TRUE,
                   metrc_seat_granted_at = COALESCE(metrc_seat_granted_at, NOW()),
                   metrc_seat_granted_by = ${grantedBy},
                   updated_at = NOW()
             WHERE company_id = ${companyId} AND id = ${userId}
        `;
    } else {
        await sql`
            UPDATE users
               SET metrc_write_seat = FALSE, metrc_seat_granted_at = NULL, metrc_seat_granted_by = NULL, updated_at = NOW()
             WHERE company_id = ${companyId} AND id = ${userId}
        `;
    }
}

export async function listMetrcWriters(companyId: string): Promise<MetrcWriterRow[]> {
    try {
        const { rows } = await sql`
            SELECT id AS user_id, name, email, role, metrc_seat_granted_at
              FROM users
             WHERE company_id = ${companyId} AND metrc_write_seat = TRUE
             ORDER BY metrc_seat_granted_at NULLS LAST, name
        `;
        return rows.map((r: any) => ({
            user_id: String(r.user_id),
            name: r.name ?? '',
            email: r.email ?? null,
            role: r.role ?? '',
            metrc_seat_granted_at: iso(r.metrc_seat_granted_at),
        }));
    } catch (err) {
        return missingSchema(err, 'users.metrc_write_seat', []);
    }
}
