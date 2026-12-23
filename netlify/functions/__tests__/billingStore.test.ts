/**
 * billingStore: SQL shapes (FOR UPDATE lock, ON CONFLICT upserts, dynamic
 * patch) and the pre-migration fallback (42P01 → null / [] on reads, writes
 * still throw).
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/billingStore.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sql = vi.fn();
vi.mock('../utils/db', () => ({ sql: (...a: unknown[]) => sql(...a), pool: {} }));

import {
    countAssignedMetrcSeats,
    findBillingAccount,
    findBillingAccountByCustomer,
    findBillingAccountBySubscription,
    insertBillingAccount,
    listBillingAccounts,
    listInvoices,
    listMetrcWriters,
    lockBillingAccount,
    markWebhookEvent,
    recordWebhookEvent,
    setUserMetrcSeat,
    updateBillingAccount,
    upsertInvoice,
    userHasMetrcSeat,
} from '../utils/billingStore';

const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
const USER = 'c0ffee00-0000-0000-0000-0000000000aa';

const undefinedTable = (name: string) => Object.assign(new Error(`relation "${name}" does not exist`), { code: '42P01' });
const undefinedColumn = (name: string) => Object.assign(new Error(`column "${name}" does not exist`), { code: '42703' });

/** The SQL text of the most recent `sql` tagged-template call (placeholders joined as ?). */
const lastSqlText = () => {
    const call = sql.mock.calls.at(-1)!;
    const strings = call[0] as string[];
    return strings.join('?').replace(/\s+/g, ' ').trim();
};
const lastSqlValues = () => sql.mock.calls.at(-1)!.slice(1);

/** Column lists are inlined into the SQL text; they must never leak into the parameter list. */
const noColumnListParams = () => {
    for (const call of sql.mock.calls) {
        for (const v of call.slice(1)) {
            if (typeof v === 'string') expect(v).not.toMatch(/company_id, billing_mode|id, company_id, payment_provider/);
        }
    }
};

const accountRow = (overrides: Record<string, unknown> = {}) => ({
    company_id: COMPANY,
    billing_mode: 'self_serve',
    payment_provider: 'stripe',
    provider_customer_id: null,
    provider_subscription_id: null,
    provider_payment_method_token: null,
    payment_method_summary: null,
    provider_metadata: '{"items":{"workspaceItemId":"si_1"}}',
    plan_code: 'trial',
    subscription_status: 'trialing',
    base_price_cents: 5000,
    metrc_seat_price_cents: 2000,
    paid_metrc_seats: 0,
    account_credit_cents: 0,
    included_monthly_microcredits: '1000000',
    cached_microcredit_balance: '500000',
    trial_ends_at: new Date('2027-01-05T00:00:00.000Z'),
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
    created_at: '2026-12-22T00:00:00.000Z',
    updated_at: '2026-12-22T00:00:00.000Z',
    ...overrides,
});

const fakeClient = () => {
    const query = vi.fn();
    return { client: { query } as unknown as import('@neondatabase/serverless').PoolClient, query };
};

beforeEach(() => {
    sql.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    noColumnListParams();
});

describe('before migrations 072–074', () => {
    it('reads on billing_accounts degrade to null / []', async () => {
        sql.mockRejectedValue(undefinedTable('billing_accounts'));
        expect(await findBillingAccount(COMPANY)).toBeNull();
        expect(await findBillingAccountByCustomer('stripe', 'cus_1')).toBeNull();
        expect(await findBillingAccountBySubscription('stripe', 'sub_1')).toBeNull();
        expect(await listBillingAccounts()).toEqual([]);
        expect(await listBillingAccounts({ subscriptionStatus: ['trialing'] })).toEqual([]);
    });

    it('lockBillingAccount on a client degrades to null', async () => {
        const { client, query } = fakeClient();
        query.mockRejectedValue(undefinedTable('billing_accounts'));
        expect(await lockBillingAccount(COMPANY, client)).toBeNull();
    });

    it('invoice and seat reads degrade too', async () => {
        sql.mockRejectedValue(undefinedTable('billing_invoices'));
        expect(await listInvoices(COMPANY)).toEqual([]);
        sql.mockRejectedValue(undefinedColumn('metrc_write_seat'));
        expect(await countAssignedMetrcSeats(COMPANY)).toBe(0);
        expect(await userHasMetrcSeat(COMPANY, USER)).toBe(false);
        expect(await listMetrcWriters(COMPANY)).toEqual([]);
    });

    it('writes still fail loudly', async () => {
        sql.mockRejectedValue(undefinedTable('billing_accounts'));
        await expect(insertBillingAccount({ companyId: COMPANY, trialEndsAt: null })).rejects.toThrow(/does not exist/);
        await expect(updateBillingAccount(COMPANY, { subscription_status: 'active' })).rejects.toThrow(/does not exist/);
        await expect(recordWebhookEvent({ providerEventId: 'evt_1', provider: 'stripe', eventType: 'x', companyId: null })).rejects.toThrow(/does not exist/);
        await expect(setUserMetrcSeat(COMPANY, USER, true, null)).rejects.toThrow(/does not exist/);
    });

    it('any other database error still propagates', async () => {
        sql.mockRejectedValue(Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' }));
        await expect(findBillingAccount(COMPANY)).rejects.toThrow('connection refused');
        await expect(listInvoices(COMPANY)).rejects.toThrow('connection refused');
    });
});

describe('billing_accounts', () => {
    it('findBillingAccount scopes by company and normalises bigint / jsonb / timestamps', async () => {
        sql.mockResolvedValue({ rows: [accountRow()] });
        const row = await findBillingAccount(COMPANY);
        expect(lastSqlText()).toMatch(/FROM billing_accounts WHERE company_id = \?/);
        expect(lastSqlValues()).toEqual([COMPANY]);
        expect(row).toMatchObject({
            company_id: COMPANY,
            included_monthly_microcredits: 1_000_000,
            cached_microcredit_balance: 500_000,
            provider_metadata: { items: { workspaceItemId: 'si_1' } },
            trial_ends_at: '2027-01-05T00:00:00.000Z',
            payment_method_summary: null,
        });
        expect(typeof row!.included_monthly_microcredits).toBe('number');
    });

    it('lockBillingAccount uses SELECT … FOR UPDATE on the transaction client', async () => {
        const { client, query } = fakeClient();
        query.mockResolvedValue({ rows: [accountRow()] });
        const row = await lockBillingAccount(COMPANY, client);
        expect(row?.company_id).toBe(COMPANY);
        expect(sql).not.toHaveBeenCalled();
        const [text, values] = query.mock.calls[0];
        expect(text).toMatch(/FROM billing_accounts WHERE company_id = \$1 FOR UPDATE/);
        expect(values).toEqual([COMPANY]);
    });

    it('insertBillingAccount is ON CONFLICT DO NOTHING and returns the stored row', async () => {
        sql.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [accountRow({ billing_mode: 'self_serve' })] });
        const row = await insertBillingAccount({ companyId: COMPANY, trialEndsAt: '2027-01-05T00:00:00.000Z', billingEmail: 'owner@example.com' });
        const insertText = (sql.mock.calls[0][0] as string[]).join('?').replace(/\s+/g, ' ');
        expect(insertText).toMatch(/INSERT INTO billing_accounts/);
        expect(insertText).toMatch(/ON CONFLICT \(company_id\) DO NOTHING/);
        expect(sql.mock.calls[0].slice(1)).toEqual([COMPANY, 'self_serve', 'stripe', 'trial', 'trialing', '2027-01-05T00:00:00.000Z', 'owner@example.com']);
        expect(row.billing_mode).toBe('self_serve');
    });

    it('updateBillingAccount sets only the given columns, casts jsonb, bumps updated_at', async () => {
        sql.mockResolvedValue({ rows: [accountRow({ subscription_status: 'active', paid_metrc_seats: 2 })] });
        const row = await updateBillingAccount(COMPANY, {
            subscription_status: 'active',
            paid_metrc_seats: 2,
            provider_metadata: { items: { seatItemId: 'si_2' } },
            payment_method_summary: null,
        });
        const text = lastSqlText();
        expect(text).toMatch(/^UPDATE billing_accounts SET subscription_status = \?, paid_metrc_seats = \?, provider_metadata = \?::jsonb, payment_method_summary = \?::jsonb, updated_at = NOW\(\) WHERE company_id = \? RETURNING/);
        expect(lastSqlValues()).toEqual(['active', 2, JSON.stringify({ items: { seatItemId: 'si_2' } }), null, COMPANY]);
        expect(row.paid_metrc_seats).toBe(2);
    });

    it('updateBillingAccount ignores unknown keys and undefined values, and reads back when nothing changes', async () => {
        sql.mockResolvedValue({ rows: [accountRow()] });
        await updateBillingAccount(COMPANY, { company_id: 'evil', created_at: 'x', subscription_status: undefined } as never);
        expect(lastSqlText()).toMatch(/^SELECT .* FROM billing_accounts WHERE company_id = \?/);
    });

    it('updateBillingAccount runs on the transaction client when given one', async () => {
        const { client, query } = fakeClient();
        query.mockResolvedValue({ rows: [accountRow({ cached_microcredit_balance: '42' })] });
        const row = await updateBillingAccount(COMPANY, { cached_microcredit_balance: 42 }, client);
        const [text, values] = query.mock.calls[0];
        expect(text).toMatch(/UPDATE billing_accounts SET cached_microcredit_balance = \$1, updated_at = NOW\(\) WHERE company_id = \$2/);
        expect(values).toEqual([42, COMPANY]);
        expect(row.cached_microcredit_balance).toBe(42);
        expect(sql).not.toHaveBeenCalled();
    });

    it('finds accounts by provider customer and subscription', async () => {
        sql.mockResolvedValue({ rows: [accountRow({ provider_customer_id: 'cus_1' })] });
        expect((await findBillingAccountByCustomer('stripe', 'cus_1'))?.provider_customer_id).toBe('cus_1');
        expect(lastSqlText()).toMatch(/payment_provider = \? AND provider_customer_id = \?/);
        expect(lastSqlValues()).toEqual(['stripe', 'cus_1']);

        sql.mockResolvedValue({ rows: [accountRow({ provider_subscription_id: 'sub_1' })] });
        expect((await findBillingAccountBySubscription('stripe', 'sub_1'))?.provider_subscription_id).toBe('sub_1');
        expect(lastSqlText()).toMatch(/payment_provider = \? AND provider_subscription_id = \?/);
    });

    it('listBillingAccounts passes optional filters as arrays', async () => {
        sql.mockResolvedValue({ rows: [accountRow(), accountRow({ company_id: 'c2' })] });
        const rows = await listBillingAccounts({ subscriptionStatus: ['trialing', 'past_due'] });
        expect(rows).toHaveLength(2);
        expect(lastSqlText()).toMatch(/subscription_status = ANY\(\?::text\[\]\)/);
        expect(lastSqlValues()).toEqual([['trialing', 'past_due'], ['trialing', 'past_due'], null, null]);
    });
});

describe('billing_invoices', () => {
    it('upsertInvoice conflicts on provider_invoice_id and returns the normalised row', async () => {
        sql.mockResolvedValue({
            rows: [{
                id: 'inv-uuid', company_id: COMPANY, payment_provider: 'stripe', provider_invoice_id: 'in_1', provider_charge_id: 'ch_1',
                invoice_number: 'NC-0001', kind: 'subscription', status: 'paid', subtotal_cents: 5000, credit_applied_cents: 0, tax_cents: 0,
                total_cents: 5000, line_items: '[{"description":"Workspace","quantity":1,"unitCents":5000,"totalCents":5000}]',
                hosted_invoice_url: null, attempt_count: 1, next_retry_at: null, failure_reason: null,
                period_start: new Date('2026-12-01T00:00:00.000Z'), period_end: new Date('2027-01-01T00:00:00.000Z'),
                paid_at: new Date('2026-12-01T00:01:00.000Z'), created_at: new Date('2026-12-01T00:01:00.000Z'),
            }],
        });
        const row = await upsertInvoice({
            company_id: COMPANY, payment_provider: 'stripe', provider_invoice_id: 'in_1', provider_charge_id: 'ch_1', invoice_number: 'NC-0001',
            kind: 'subscription', status: 'paid', subtotal_cents: 5000, credit_applied_cents: 0, tax_cents: 0, total_cents: 5000,
            line_items: [{ description: 'Workspace', quantity: 1, unitCents: 5000, totalCents: 5000 }], hosted_invoice_url: null,
            attempt_count: 1, next_retry_at: null, failure_reason: null, period_start: '2026-12-01T00:00:00.000Z', period_end: '2027-01-01T00:00:00.000Z',
            paid_at: '2026-12-01T00:01:00.000Z',
        });
        const text = lastSqlText();
        expect(text).toMatch(/INSERT INTO billing_invoices/);
        expect(text).toMatch(/ON CONFLICT \(provider_invoice_id\) DO UPDATE SET/);
        expect(text).toMatch(/RETURNING/);
        expect(text).not.toMatch(/\? FROM|RETURNING \?/);
        expect(lastSqlValues()).toEqual([
            null, COMPANY, 'stripe', 'in_1', 'ch_1', 'NC-0001', 'subscription', 'paid', 5000, 0, 0, 5000,
            '[{"description":"Workspace","quantity":1,"unitCents":5000,"totalCents":5000}]', null,
            1, null, null, '2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', '2026-12-01T00:01:00.000Z',
        ]);
        expect(row).toMatchObject({
            id: 'inv-uuid', kind: 'subscription', status: 'paid', total_cents: 5000,
            line_items: [{ description: 'Workspace', quantity: 1, unitCents: 5000, totalCents: 5000 }],
            period_end: '2027-01-01T00:00:00.000Z', paid_at: '2026-12-01T00:01:00.000Z',
        });
    });

    it('listInvoices orders newest first and caps the limit', async () => {
        sql.mockResolvedValue({ rows: [] });
        await listInvoices(COMPANY, 10_000);
        expect(lastSqlText()).toMatch(/WHERE company_id = \? ORDER BY created_at DESC LIMIT \?/);
        expect(lastSqlValues()).toEqual([COMPANY, 500]);
    });
});

describe('payment_webhook_events', () => {
    it('recordWebhookEvent inserts ON CONFLICT DO NOTHING and reports duplicates', async () => {
        sql.mockResolvedValueOnce({ rows: [{ provider_event_id: 'evt_1' }] });
        expect(await recordWebhookEvent({ providerEventId: 'evt_1', provider: 'stripe', eventType: 'invoice.paid', companyId: COMPANY })).toBe('new');
        const text = lastSqlText();
        expect(text).toMatch(/INSERT INTO payment_webhook_events/);
        expect(text).toMatch(/ON CONFLICT \(provider_event_id\) DO NOTHING RETURNING provider_event_id/);
        expect(lastSqlValues()).toEqual(['evt_1', 'stripe', 'invoice.paid', COMPANY]);

        sql.mockResolvedValueOnce({ rows: [] });
        expect(await recordWebhookEvent({ providerEventId: 'evt_1', provider: 'stripe', eventType: 'invoice.paid', companyId: COMPANY })).toBe('duplicate');
    });

    it('markWebhookEvent stamps status, error and processed_at', async () => {
        sql.mockResolvedValue({ rows: [] });
        await markWebhookEvent('evt_1', 'failed', 'boom');
        expect(lastSqlText()).toMatch(/UPDATE payment_webhook_events SET status = \?, error = \?, processed_at = NOW\(\) WHERE provider_event_id = \?/);
        expect(lastSqlValues()).toEqual(['failed', 'boom', 'evt_1']);
        await markWebhookEvent('evt_2', 'processed');
        expect(lastSqlValues()).toEqual(['processed', null, 'evt_2']);
    });
});

describe('Metrc writer seats', () => {
    it('counts and checks seats scoped to the company', async () => {
        sql.mockResolvedValue({ rows: [{ n: 3 }] });
        expect(await countAssignedMetrcSeats(COMPANY)).toBe(3);
        expect(lastSqlText()).toMatch(/FROM users WHERE company_id = \? AND metrc_write_seat = TRUE/);

        sql.mockResolvedValue({ rows: [{ metrc_write_seat: true }] });
        expect(await userHasMetrcSeat(COMPANY, USER)).toBe(true);
        expect(lastSqlValues()).toEqual([COMPANY, USER]);
        sql.mockResolvedValue({ rows: [] });
        expect(await userHasMetrcSeat(COMPANY, USER)).toBe(false);
    });

    it('setUserMetrcSeat grants (keeping the first grant time) and revokes', async () => {
        sql.mockResolvedValue({ rows: [] });
        await setUserMetrcSeat(COMPANY, USER, true, 'director-1');
        let text = lastSqlText();
        expect(text).toMatch(/SET metrc_write_seat = TRUE/);
        expect(text).toMatch(/metrc_seat_granted_at = COALESCE\(metrc_seat_granted_at, NOW\(\)\)/);
        expect(text).toMatch(/WHERE company_id = \? AND id = \?/);
        expect(lastSqlValues()).toEqual(['director-1', COMPANY, USER]);

        await setUserMetrcSeat(COMPANY, USER, false, null);
        text = lastSqlText();
        expect(text).toMatch(/SET metrc_write_seat = FALSE, metrc_seat_granted_at = NULL, metrc_seat_granted_by = NULL/);
        expect(lastSqlValues()).toEqual([COMPANY, USER]);
    });

    it('listMetrcWriters returns the seated users', async () => {
        sql.mockResolvedValue({ rows: [{ user_id: USER, name: 'Dana', email: 'dana@example.com', role: 'department_manager', metrc_seat_granted_at: new Date('2026-12-22T10:00:00.000Z') }] });
        expect(await listMetrcWriters(COMPANY)).toEqual([
            { user_id: USER, name: 'Dana', email: 'dana@example.com', role: 'department_manager', metrc_seat_granted_at: '2026-12-22T10:00:00.000Z' },
        ]);
        expect(lastSqlText()).toMatch(/WHERE company_id = \? AND metrc_write_seat = TRUE/);
    });
});
