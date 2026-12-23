/**
 * In-memory stand-in for utils/billingStore so the billing rules, handlers
 * and daily runner can be tested without Postgres. Not a test file itself.
 */
import type { BillingAccountRow, BillingInvoiceRow, BillingAccountPatch, UpsertInvoiceInput, InsertBillingAccountInput, ListBillingAccountsFilter, MetrcWriterRow } from '../utils/billingStore';
import type { GrantCreditsFn, GrantCreditsInput } from '../../../shared/billing/types';

export const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
export const OTHER_COMPANY = 'c0ffee00-0000-0000-0000-000000000002';
export const DAY_MS = 86_400_000;

export function accountRow(overrides: Partial<BillingAccountRow> = {}): BillingAccountRow {
    const now = new Date().toISOString();
    return {
        company_id: COMPANY,
        billing_mode: 'self_serve',
        payment_provider: 'mock',
        provider_customer_id: null,
        provider_subscription_id: null,
        provider_payment_method_token: null,
        payment_method_summary: null,
        provider_metadata: {},
        plan_code: 'trial',
        subscription_status: 'trialing',
        base_price_cents: 5000,
        metrc_seat_price_cents: 2000,
        paid_metrc_seats: 0,
        account_credit_cents: 0,
        included_monthly_microcredits: 1_000_000,
        cached_microcredit_balance: 0,
        trial_ends_at: new Date(Date.now() + 10 * DAY_MS).toISOString(),
        current_period_start: null,
        current_period_end: null,
        grace_period_ends_at: null,
        cancel_at_period_end: false,
        auto_reload_enabled: false,
        auto_reload_threshold_microcredits: null,
        auto_reload_pack_code: null,
        auto_reload_monthly_cap_cents: null,
        auto_reload_spent_period_cents: 0,
        last_auto_reload_at: null,
        billing_email: 'owner@example.com',
        created_at: now,
        updated_at: now,
        ...overrides,
    };
}

export interface FakeUser { id: string; company_id: string; name: string; email: string | null; role: string; metrc_write_seat: boolean; metrc_seat_granted_at: string | null; }

export function createFakeBillingStore() {
    const accounts = new Map<string, BillingAccountRow>();
    const invoices: BillingInvoiceRow[] = [];
    const events = new Map<string, { status: string; error: string | null; eventType: string }>();
    const users = new Map<string, FakeUser>();
    let invoiceSeq = 0;

    const module = {
        async findBillingAccount(companyId: string) { return accounts.get(companyId) ?? null; },
        async lockBillingAccount(companyId: string) { return accounts.get(companyId) ?? null; },
        async insertBillingAccount(input: InsertBillingAccountInput) {
            if (!accounts.has(input.companyId)) {
                accounts.set(input.companyId, accountRow({
                    company_id: input.companyId,
                    billing_mode: input.billingMode ?? 'self_serve',
                    plan_code: input.planCode ?? 'trial',
                    subscription_status: input.subscriptionStatus ?? 'trialing',
                    trial_ends_at: input.trialEndsAt,
                    billing_email: input.billingEmail ?? null,
                    payment_provider: input.paymentProvider ?? 'stripe',
                }));
            }
            return accounts.get(input.companyId)!;
        },
        async updateBillingAccount(companyId: string, patch: BillingAccountPatch) {
            const existing = accounts.get(companyId);
            if (!existing) throw new Error(`billing_accounts row for ${companyId} not found`);
            const next = { ...existing, ...patch, updated_at: new Date().toISOString() } as BillingAccountRow;
            accounts.set(companyId, next);
            return next;
        },
        async findBillingAccountByCustomer(provider: string, customerId: string) {
            return [...accounts.values()].find(a => a.payment_provider === provider && a.provider_customer_id === customerId) ?? null;
        },
        async findBillingAccountBySubscription(provider: string, subscriptionId: string) {
            return [...accounts.values()].find(a => a.payment_provider === provider && a.provider_subscription_id === subscriptionId) ?? null;
        },
        async listBillingAccounts(filter: ListBillingAccountsFilter = {}) {
            return [...accounts.values()].filter(a =>
                (!filter.subscriptionStatus || filter.subscriptionStatus.includes(a.subscription_status)) &&
                (!filter.billingMode || filter.billingMode.includes(a.billing_mode)));
        },
        async upsertInvoice(input: UpsertInvoiceInput) {
            const idx = invoices.findIndex(i => i.provider_invoice_id !== null && i.provider_invoice_id === input.provider_invoice_id);
            if (idx >= 0) {
                const prev = invoices[idx];
                invoices[idx] = {
                    ...prev, ...input, id: prev.id, created_at: prev.created_at,
                    invoice_number: input.invoice_number ?? prev.invoice_number,
                    subtotal_cents: input.subtotal_cents ?? prev.subtotal_cents,
                    total_cents: input.total_cents ?? prev.total_cents,
                    hosted_invoice_url: input.hosted_invoice_url ?? prev.hosted_invoice_url,
                    attempt_count: Math.max(input.attempt_count ?? 0, prev.attempt_count),
                    period_start: input.period_start ?? prev.period_start,
                    period_end: input.period_end ?? prev.period_end,
                    paid_at: input.paid_at ?? prev.paid_at,
                } as BillingInvoiceRow;
                return invoices[idx];
            }
            invoiceSeq += 1;
            const row: BillingInvoiceRow = { ...input, id: input.id ?? `inv-${invoiceSeq}`, created_at: new Date().toISOString() } as BillingInvoiceRow;
            invoices.push(row);
            return row;
        },
        async listInvoices(companyId: string, limit = 50) {
            return invoices.filter(i => i.company_id === companyId).slice().reverse().slice(0, limit);
        },
        async recordWebhookEvent(input: { providerEventId: string; eventType: string }) {
            if (events.has(input.providerEventId)) return 'duplicate' as const;
            events.set(input.providerEventId, { status: 'received', error: null, eventType: input.eventType });
            return 'new' as const;
        },
        async markWebhookEvent(id: string, status: string, error: string | null = null) {
            const e = events.get(id);
            if (e) events.set(id, { ...e, status, error });
        },
        async countAssignedMetrcSeats(companyId: string) {
            return [...users.values()].filter(u => u.company_id === companyId && u.metrc_write_seat).length;
        },
        async userHasMetrcSeat(companyId: string, userId: string) {
            const u = users.get(userId);
            return Boolean(u && u.company_id === companyId && u.metrc_write_seat);
        },
        async setUserMetrcSeat(companyId: string, userId: string, enabled: boolean) {
            const u = users.get(userId);
            if (!u || u.company_id !== companyId) return;
            users.set(userId, { ...u, metrc_write_seat: enabled, metrc_seat_granted_at: enabled ? (u.metrc_seat_granted_at ?? new Date().toISOString()) : null });
        },
        async listMetrcWriters(companyId: string): Promise<MetrcWriterRow[]> {
            return [...users.values()].filter(u => u.company_id === companyId && u.metrc_write_seat).map(u => ({ user_id: u.id, name: u.name, email: u.email, role: u.role, metrc_seat_granted_at: u.metrc_seat_granted_at }));
        },
    };

    const reset = () => {
        accounts.clear();
        invoices.length = 0;
        events.clear();
        users.clear();
        invoiceSeq = 0;
    };

    return { module, accounts, invoices, events, users, reset };
}

/** A grantCredits double with the real idempotency rule: one grant per key. */
export function createFakeGrants() {
    const grants: GrantCreditsInput[] = [];
    const keys = new Set<string>();
    const grantCredits: GrantCreditsFn = async (input) => {
        if (keys.has(input.idempotencyKey)) return { granted: false, grantId: null };
        keys.add(input.idempotencyKey);
        grants.push(input);
        return { granted: true, grantId: `grant-${grants.length}` };
    };
    return { grants, grantCredits, reset: () => { grants.length = 0; keys.clear(); } };
}

/** sql`` double that answers `SELECT ... FROM users` from the fake user map and 42P01 elsewhere. */
export function fakeSqlForUsers(users: Map<string, FakeUser>) {
    return async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?');
        if (/FROM users/i.test(text)) {
            const [companyId, userId] = values as [string, string];
            const u = users.get(userId);
            return { rows: u && u.company_id === companyId ? [{ id: u.id, email: u.email, name: u.name, role: u.role }] : [] };
        }
        if (/FROM metrc_connections/i.test(text)) {
            throw Object.assign(new Error('relation "metrc_connections" does not exist'), { code: '42P01' });
        }
        return { rows: [] };
    };
}
