/**
 * billing-* handlers with the mock provider and an in-memory store:
 *   - role gates (any role reads status and the seat summary; director/admin
 *     for checkout, portal, invoices, credits, seat changes),
 *   - BillingStatus shape,
 *   - checkout validation and the provider customer id being stored,
 *   - Metrc seat PATCH math (provider quantity only grows when paid seats
 *     are exhausted; shrinks to the assigned count on disable),
 *   - auto-reload validation.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/billingHandlers.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { accountRow, COMPANY, createFakeGrants, type FakeUser } from './billingFakes';

const fake = await vi.hoisted(async () => (await import('./billingFakes')).createFakeBillingStore());
vi.mock('../utils/billingStore', () => fake.module);
vi.mock('../utils/db', async () => {
    const { fakeSqlForUsers } = await import('./billingFakes');
    return { sql: (...a: unknown[]) => (fakeSqlForUsers(fake.users) as (...x: unknown[]) => unknown)(...a), pool: {} };
});
const resolveContext = vi.fn();
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: (...a: unknown[]) => resolveContext(...a) };
});

import { handler as status } from '../billing-status';
import { handler as checkout } from '../billing-checkout';
import { handler as portal } from '../billing-portal';
import { handler as invoices } from '../billing-invoices';
import { handler as credits } from '../billing-credits';
import { handler as seats } from '../billing-metrc-seats';
import { getBillingProvider, resetBillingProviders } from '../utils/payments';
import { mockCustomerId, mockSubscriptionId } from '../utils/payments/mock';
import { setCreditEngine } from '../utils/billing';

type H = typeof status;
const director = { userId: 'u-dir', companyId: COMPANY, role: 'director', departments: [] };
const technician = { ...director, userId: 'u-tech', role: 'technician' };
const manager = { ...director, userId: 'u-mgr', role: 'department_manager', departments: ['compliance'] };

function call(h: H, method: string, body?: unknown, opts: { as?: 'director' | 'tech' | 'mgr' | 'nobody'; query?: Record<string, string> } = {}) {
    const auth = opts.as === 'nobody' ? 'Bearer nope' : opts.as === 'tech' ? 'Bearer tech' : opts.as === 'mgr' ? 'Bearer mgr' : 'Bearer good';
    return h(
        { httpMethod: method, headers: { authorization: auth }, body: body === undefined ? null : JSON.stringify(body), queryStringParameters: opts.query ?? null } as Parameters<H>[0],
        {} as Parameters<H>[1],
    ) as Promise<{ statusCode: number; body: string }>;
}
const parse = (r: { body: string }) => JSON.parse(r.body);

const user = (id: string, overrides: Partial<FakeUser> = {}): FakeUser => ({ id, company_id: COMPANY, name: id, email: `${id}@x.com`, role: 'technician', metrc_write_seat: false, metrc_seat_granted_at: null, ...overrides });
const grants = createFakeGrants();

beforeEach(() => {
    fake.reset();
    grants.reset();
    resetBillingProviders();
    process.env.BILLING_PROVIDER = 'mock';
    process.env.BILLING_SHADOW_MODE = 'false';
    process.env.URL = 'https://app.neurocann.test';
    delete process.env.CONTEXT;
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.STRIPE_SECRET_KEY;
    resolveContext.mockReset().mockImplementation(async (h?: string) => (h === 'Bearer good' ? director : h === 'Bearer tech' ? technician : h === 'Bearer mgr' ? manager : null));
    setCreditEngine({
        available: true,
        grantCredits: grants.grantCredits,
        async getCreditBalance() {
            return { availableMicrocredits: 420_000, reservedMicrocredits: 0, trialRemainingMicrocredits: 420_000, includedRemainingMicrocredits: 0, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000, lowCredit: false, nextResetAt: null };
        },
        async getUsageBreakdown(_c, periodStart, periodEnd) {
            return { periodStart, periodEnd, totalMicrocredits: 80_000, byWorkflow: [{ workflow: 'ai_chat', microcredits: 80_000, calls: 4 }], byUser: [], byDay: [], ledger: [] };
        },
    });
    for (const u of [user('u-dir', { role: 'director' }), user('u-tech'), user('u-mgr', { role: 'department_manager' }), user('u-a'), user('u-b')]) fake.users.set(u.id, u);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('role gates', () => {
    it('401 without a session everywhere', async () => {
        expect((await call(status, 'GET', undefined, { as: 'nobody' })).statusCode).toBe(401);
        expect((await call(checkout, 'POST', {}, { as: 'nobody' })).statusCode).toBe(401);
        expect((await call(portal, 'POST', {}, { as: 'nobody' })).statusCode).toBe(401);
        expect((await call(invoices, 'GET', undefined, { as: 'nobody' })).statusCode).toBe(401);
        expect((await call(credits, 'GET', undefined, { as: 'nobody' })).statusCode).toBe(401);
        expect((await call(seats, 'GET', undefined, { as: 'nobody' })).statusCode).toBe(401);
    });

    it('any role can read status and the seat summary; only director/admin can change money things', async () => {
        fake.accounts.set(COMPANY, accountRow());
        expect((await call(status, 'GET', undefined, { as: 'tech' })).statusCode).toBe(200);
        expect(parse(await call(status, 'GET', undefined, { as: 'tech' })).canManage).toBe(false);
        expect((await call(seats, 'GET', undefined, { as: 'tech' })).statusCode).toBe(200);
        for (const [h, method, body] of [
            [checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly' }],
            [portal, 'POST', {}],
            [invoices, 'GET', undefined],
            [credits, 'GET', undefined],
            [credits, 'PATCH', { enabled: false }],
            [seats, 'POST', { seats: 1 }],
            [seats, 'PATCH', { userId: 'u-a', enabled: true }],
        ] as Array<[H, string, unknown]>) {
            for (const as of ['tech', 'mgr'] as const) {
                const res = await call(h, method, body, { as });
                expect(res.statusCode, `${method} as ${as}`).toBe(403);
                expect(parse(res).code).toBe('ROLE');
            }
        }
    });
});

describe('billing-status', () => {
    it('returns the BillingStatus shape for a trialing self-serve account', async () => {
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY) }));
        fake.users.set('u-a', user('u-a', { metrc_write_seat: true }));
        const body = parse(await call(status, 'GET'));
        expect(body).toMatchObject({
            companyId: COMPANY, billingMode: 'self_serve', paymentProvider: 'mock', planCode: 'trial', subscriptionStatus: 'trialing',
            basePriceCents: 5000, metrcSeatPriceCents: 2000, paidMetrcSeats: 0, assignedMetrcSeats: 1, paymentMethod: null, billingEmail: 'owner@example.com',
            credits: { availableMicrocredits: 420_000, includedMonthlyMicrocredits: 1_000_000 },
            autoReload: { enabled: false, thresholdMicrocredits: null, packCode: null, monthlyCapCents: null, spentThisPeriodCents: 0 },
            enforcement: { shadowMode: false, writesAllowed: true, aiAllowed: true, metrcMutationsAllowed: true },
            canManage: true, portalAvailable: true, checkoutAvailable: true,
        });
        expect(body.trialDaysLeft).toBe(10);
        expect(typeof body.trialEndsAt).toBe('string');
    });

    describe('company with no billing row yet (sign-up provisioning still in flight)', () => {
        it('provisions the trial row with the starter credits on read instead of describing an enterprise plan', async () => {
            const res = await call(status, 'GET', undefined, { as: 'tech' });
            expect(res.statusCode).toBe(200);
            const body = parse(res);
            expect(body).toMatchObject({ billingMode: 'self_serve', planCode: 'trial', subscriptionStatus: 'trialing', trialDaysLeft: 14, billingEmail: 'u-tech@x.com', checkoutAvailable: true, enforcement: { writesAllowed: true } });
            expect(body.billingMode).not.toBe('grandfathered');
            expect(fake.accounts.get(COMPANY)).toMatchObject({ billing_mode: 'self_serve', subscription_status: 'trialing', billing_email: 'u-tech@x.com' });
            expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'trial', idempotencyKey: `trial:${COMPANY}`, microcredits: 500_000 })]);
        });

        it('withholds the starter credits when the signed-in user has a disposable email', async () => {
            fake.users.set('u-dir', user('u-dir', { role: 'director', email: 'x@mailinator.com' }));
            const body = parse(await call(status, 'GET'));
            expect(body.subscriptionStatus).toBe('trialing');
            expect(grants.grants).toEqual([]);
            expect(fake.accounts.get(COMPANY)!.provider_metadata.trialCreditsWithheld).toBe('disposable_email');
        });

        it('converges with auth.ts provisioning racing it: one row, one starter grant', async () => {
            const { ensureBillingAccount } = await import('../utils/billing');
            const [, res] = await Promise.all([
                ensureBillingAccount(COMPANY, { billingEmail: 'u-dir@x.com' }, { grantCredits: grants.grantCredits }),
                call(status, 'GET'),
            ]);
            expect(parse(res)).toMatchObject({ billingMode: 'self_serve', subscriptionStatus: 'trialing' });
            expect(fake.accounts.size).toBe(1);
            expect(grants.grants).toHaveLength(1);
            // The next read has nothing left to provision or grant.
            await call(status, 'GET');
            expect(grants.grants).toHaveLength(1);
        });

        it('answers 503 provisioning (never an enterprise status) when the row cannot be created', async () => {
            const insert = vi.spyOn(fake.module, 'insertBillingAccount').mockRejectedValue(Object.assign(new Error('relation "billing_accounts" does not exist'), { code: '42P01' }));
            vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                const res = await call(status, 'GET');
                expect(res.statusCode).toBe(503);
                expect((res as { headers?: Record<string, string> }).headers?.['Retry-After']).toBe('2');
                expect(parse(res)).toMatchObject({ provisioning: true, retryAfterMs: 2000 });
                expect(parse(res).billingMode).toBeUndefined();
            } finally {
                insert.mockRestore();
            }
        });
    });

    it('falls back to the cached balance when the credit engine fails', async () => {
        setCreditEngine({ available: true, grantCredits: grants.grantCredits, getCreditBalance: async () => { throw new Error('ledger down'); }, getUsageBreakdown: async () => { throw new Error('x'); } });
        fake.accounts.set(COMPANY, accountRow({ cached_microcredit_balance: 123_000 }));
        expect(parse(await call(status, 'GET')).credits.availableMicrocredits).toBe(123_000);
    });

    it('self-heals a trial that never received its starter credits, before reading the balance', async () => {
        fake.accounts.set(COMPANY, accountRow());
        const order: string[] = [];
        setCreditEngine({
            available: true,
            grantCredits: async (input) => { order.push('grant'); return grants.grantCredits(input); },
            async getCreditBalance() { order.push('balance'); return { availableMicrocredits: 500_000, reservedMicrocredits: 0, trialRemainingMicrocredits: 500_000, includedRemainingMicrocredits: 0, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000, lowCredit: false, nextResetAt: null }; },
            async getUsageBreakdown() { throw new Error('unused'); },
        });
        const body = parse(await call(status, 'GET', undefined, { as: 'tech' }));
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'trial', idempotencyKey: `trial:${COMPANY}`, microcredits: 500_000 })]);
        expect(order).toEqual(['grant', 'balance']);
        expect(body.credits.availableMicrocredits).toBe(500_000);
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialGrantedAt).toBeTruthy();
        // Second read: nothing more to grant.
        await call(status, 'GET');
        expect(grants.grants).toHaveLength(1);
    });

    it('gives a grandfathered row the enterprise allowance on read and reports 5,000 included with no period end', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered', plan_code: 'enterprise', subscription_status: 'active', current_period_end: null, trial_ends_at: null }));
        const body = parse(await call(status, 'GET'));
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'plan_monthly', microcredits: 5_000_000, idempotencyKey: expect.stringMatching(new RegExp(`^ent:${COMPANY}:\\d{4}-\\d{2}$`)) })]);
        expect(body).toMatchObject({ billingMode: 'grandfathered', planCode: 'enterprise', currentPeriodEnd: null });
        expect(fake.accounts.get(COMPANY)!.included_monthly_microcredits).toBe(5_000_000);
    });

    it('keeps serving status when the top-up itself fails', async () => {
        fake.accounts.set(COMPANY, accountRow());
        setCreditEngine({ available: true, grantCredits: async () => { throw new Error('ledger down'); }, getCreditBalance: async () => ({ availableMicrocredits: 0, reservedMicrocredits: 0, trialRemainingMicrocredits: 0, includedRemainingMicrocredits: 0, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000, lowCredit: true, nextResetAt: null }), getUsageBreakdown: async () => { throw new Error('x'); } });
        const res = await call(status, 'GET');
        expect(res.statusCode).toBe(200);
        expect(parse(res).subscriptionStatus).toBe('trialing');
    });
});

describe('billing-checkout', () => {
    it('validates the request', async () => {
        fake.accounts.set(COMPANY, accountRow());
        expect(parse(await call(checkout, 'POST', { kind: 'nope' })).code).toBe('KIND');
        expect(parse(await call(checkout, 'POST', { kind: 'subscription', planCode: 'enterprise' })).code).toBe('PLAN');
        expect(parse(await call(checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly', metrcSeats: 101 })).code).toBe('SEATS');
        expect(parse(await call(checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly', metrcSeats: 1.5 })).code).toBe('SEATS');
        expect(parse(await call(checkout, 'POST', { kind: 'credit_pack', packCode: 'pack_5' })).code).toBe('PACK');
        expect(parse(await call(checkout, 'POST', { kind: 'credit_pack', packCode: 'pack_25', successPath: 'https://evil.example' })).code).toBe('PATH');
        expect(parse(await call(checkout, 'POST', { kind: 'credit_pack', packCode: 'pack_25', successPath: '//evil.example' })).code).toBe('PATH');
        expect((await call(checkout, 'GET')).statusCode).toBe(405);
    });

    it('starts a subscription checkout through the provider, stores the customer id, and builds same-origin URLs', async () => {
        fake.accounts.set(COMPANY, accountRow());
        const res = await call(checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly', metrcSeats: 2 });
        expect(res.statusCode).toBe(200);
        expect(parse(res).checkoutUrl).toContain('mock_checkout=subscription');
        expect(fake.accounts.get(COMPANY)).toMatchObject({ provider_customer_id: mockCustomerId(COMPANY), payment_provider: 'mock' });
        const provider = getBillingProvider('mock') as ReturnType<typeof import('../utils/payments/mock').createMockProvider>;
        expect(provider.state.calls[0]).toMatchObject({ method: 'createSubscriptionCheckout', args: { companyId: COMPANY, planCode: 'workspace_monthly', metrcSeats: 2, customerEmail: 'owner@example.com', existingCustomerId: null, successUrl: 'https://app.neurocann.test/?billing=success', cancelUrl: 'https://app.neurocann.test/?billing=cancel' } });
    });

    it('creates a billing row on the fly for a company without one, and honours custom paths', async () => {
        // The paths the Settings → Billing UI (WS-F) sends.
        const res = await call(checkout, 'POST', { kind: 'credit_pack', packCode: 'pack_25', successPath: '/settings?section=billing&billing=success', cancelPath: '/settings?section=billing&billing=cancel' });
        expect(res.statusCode).toBe(200);
        expect(fake.accounts.get(COMPANY)).toMatchObject({ subscription_status: 'trialing', billing_mode: 'self_serve' });
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'trial', idempotencyKey: `trial:${COMPANY}` })]);
        const provider = getBillingProvider('mock') as ReturnType<typeof import('../utils/payments/mock').createMockProvider>;
        expect(provider.state.calls[0]).toMatchObject({
            method: 'createCreditTopUpCheckout',
            args: { packCode: 'pack_25', customerEmail: 'u-dir@x.com', successUrl: 'https://app.neurocann.test/settings?section=billing&billing=success', cancelUrl: 'https://app.neurocann.test/settings?section=billing&billing=cancel' },
        });
    });

    it('refuses for grandfathered workspaces, already-active subscriptions, and unconfigured providers', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered' }));
        expect(parse(await call(checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly' })).code).toBe('NOT_SELF_SERVE');
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', provider_subscription_id: 'sub_1' }));
        expect(parse(await call(checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly' })).code).toBe('ALREADY_SUBSCRIBED');
        process.env.BILLING_PROVIDER = 'stripe';
        const res = await call(checkout, 'POST', { kind: 'subscription', planCode: 'workspace_monthly' });
        expect(res.statusCode).toBe(503);
        expect(parse(res).code).toBe('PROVIDER_NOT_CONFIGURED');
    });
});

describe('billing-portal and billing-invoices', () => {
    it('409 without a customer, portal URL with one', async () => {
        fake.accounts.set(COMPANY, accountRow());
        expect(parse(await call(portal, 'POST', {})).code).toBe('NO_CUSTOMER');
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY) }));
        const res = await call(portal, 'POST', {});
        expect(res.statusCode).toBe(200);
        expect(parse(res).portalUrl).toContain('mock_portal=1');
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: 'x', payment_provider: 'manual' }));
        expect(parse(await call(portal, 'POST', {})).code).toBe('NO_PORTAL');
    });

    it('lists invoices as DTOs, newest first', async () => {
        fake.accounts.set(COMPANY, accountRow());
        await fake.module.upsertInvoice({ company_id: COMPANY, payment_provider: 'mock', provider_invoice_id: 'in_1', provider_charge_id: null, invoice_number: 'A-1', kind: 'subscription', status: 'paid', subtotal_cents: 5000, credit_applied_cents: 0, tax_cents: 0, total_cents: 5000, line_items: [{ description: 'Workspace', quantity: 1, unitCents: 5000, totalCents: 5000 }], hosted_invoice_url: null, attempt_count: 1, next_retry_at: null, failure_reason: null, period_start: null, period_end: null, paid_at: null });
        await fake.module.upsertInvoice({ company_id: COMPANY, payment_provider: 'mock', provider_invoice_id: 'in_2', provider_charge_id: null, invoice_number: 'A-2', kind: 'credit_topup', status: 'paid', subtotal_cents: 2500, credit_applied_cents: 0, tax_cents: 0, total_cents: 2500, line_items: [], hosted_invoice_url: 'https://inv/2', attempt_count: 1, next_retry_at: null, failure_reason: null, period_start: null, period_end: null, paid_at: null });
        const body = parse(await call(invoices, 'GET'));
        expect(body.map((i: { invoiceNumber: string }) => i.invoiceNumber)).toEqual(['A-2', 'A-1']);
        expect(body[1]).toMatchObject({ kind: 'subscription', status: 'paid', totalCents: 5000, lineItems: [{ description: 'Workspace', quantity: 1, unitCents: 5000, totalCents: 5000 }], hostedInvoiceUrl: null, failureReason: null });
        expect(parse(await call(invoices, 'GET', undefined, { query: { limit: '1' } }))).toHaveLength(1);
    });
});

describe('billing-credits', () => {
    it('GET returns the usage breakdown plus balance, defaulting to the billing period', async () => {
        const start = new Date(Date.now() - 10 * 86_400_000).toISOString();
        const end = new Date(Date.now() + 20 * 86_400_000).toISOString();
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', plan_code: 'workspace_monthly', current_period_start: start, current_period_end: end }));
        const body = parse(await call(credits, 'GET'));
        expect(body).toMatchObject({ periodStart: start, periodEnd: end, totalMicrocredits: 80_000, balance: { availableMicrocredits: 420_000 } });
        // Exact key set the Settings → Billing UI (WS-F) consumes.
        expect(Object.keys(body).sort()).toEqual(['balance', 'byDay', 'byUser', 'byWorkflow', 'ledger', 'periodEnd', 'periodStart', 'totalMicrocredits']);
        expect(parse(await call(credits, 'GET', undefined, { query: { from: 'yesterday' } })).code).toBe('RANGE');
        expect(parse(await call(credits, 'GET', undefined, { query: { from: '2026-01-01', to: '2025-01-01' } })).code).toBe('RANGE');
    });

    it('GET defaults to the trial window for a trialing company and the calendar month for a grandfathered one', async () => {
        const trialEndsAt = new Date(Date.now() + 10 * 86_400_000).toISOString();
        fake.accounts.set(COMPANY, accountRow({ trial_ends_at: trialEndsAt }));
        const trial = parse(await call(credits, 'GET'));
        expect(trial.periodEnd).toBe(trialEndsAt);
        expect(Math.round((Date.parse(trial.periodEnd) - Date.parse(trial.periodStart)) / 86_400_000)).toBe(14);

        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered', plan_code: 'enterprise', subscription_status: 'active', trial_ends_at: null, current_period_start: null, current_period_end: null }));
        const month = parse(await call(credits, 'GET'));
        const now = new Date();
        expect(month.periodStart).toBe(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString());
        expect(month.periodEnd).toBe(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString());
    });

    it('PATCH validates auto-reload and requires a saved payment method to enable it', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active' }));
        expect(parse(await call(credits, 'PATCH', { packCode: 'pack_9' })).code).toBe('PACK');
        expect(parse(await call(credits, 'PATCH', { thresholdMicrocredits: -1 })).code).toBe('THRESHOLD');
        expect(parse(await call(credits, 'PATCH', { packCode: 'pack_100', monthlyCapCents: 5000 })).code).toBe('CAP');
        expect(parse(await call(credits, 'PATCH', { enabled: true })).code).toBe('PACK');
        expect(parse(await call(credits, 'PATCH', { enabled: true, packCode: 'pack_25' })).code).toBe('THRESHOLD');
        const noCard = await call(credits, 'PATCH', { enabled: true, packCode: 'pack_25', thresholdMicrocredits: 100_000 });
        expect(noCard.statusCode).toBe(409);
        expect(parse(noCard).code).toBe('PAYMENT_METHOD_REQUIRED');

        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', provider_payment_method_token: 'mock_pm' }));
        const ok = await call(credits, 'PATCH', { enabled: true, packCode: 'pack_25', thresholdMicrocredits: 100_000, monthlyCapCents: 10_000 });
        expect(ok.statusCode).toBe(200);
        expect(parse(ok)).toEqual({ enabled: true, thresholdMicrocredits: 100_000, packCode: 'pack_25', monthlyCapCents: 10_000, spentThisPeriodCents: 0 });
        expect(parse(await call(credits, 'PATCH', { enabled: false, monthlyCapCents: null }))).toMatchObject({ enabled: false, monthlyCapCents: null, packCode: 'pack_25' });
    });
});

describe('billing-metrc-seats', () => {
    const subscribedAccount = () => accountRow({ subscription_status: 'active', plan_code: 'workspace_monthly', provider_customer_id: mockCustomerId(COMPANY), provider_subscription_id: mockSubscriptionId(COMPANY), provider_metadata: { items: { workspaceItemId: 'si_ws' } } });
    const mockState = () => (getBillingProvider('mock') as ReturnType<typeof import('../utils/payments/mock').createMockProvider>).state;

    it('GET summarises paid vs assigned seats and who holds them', async () => {
        fake.accounts.set(COMPANY, subscribedAccount());
        fake.users.set('u-a', user('u-a', { metrc_write_seat: true, metrc_seat_granted_at: '2026-06-01T00:00:00.000Z' }));
        fake.accounts.get(COMPANY)!.paid_metrc_seats = 2;
        const body = parse(await call(seats, 'GET', undefined, { as: 'tech' }));
        expect(body).toMatchObject({ paidSeats: 2, assignedSeats: 1, seatPriceCents: 2000, syncBillable: true, syncBillableReason: 'paid_seat' });
        expect(body.writers).toEqual([{ userId: 'u-a', name: 'u-a', email: 'u-a@x.com', role: 'technician', grantedAt: '2026-06-01T00:00:00.000Z', hasPersonalConnection: false }]);
    });

    it('POST previews the proration for a subscribed workspace and a plain price otherwise', async () => {
        fake.accounts.set(COMPANY, accountRow());
        expect(parse(await call(seats, 'POST', { seats: 2 }))).toMatchObject({ seatsBefore: 0, seatsAfter: 2, immediateChargeCents: 0, nextInvoiceCents: 9000, currency: 'usd' });
        expect(parse(await call(seats, 'POST', { seats: 101 })).code).toBe('SEATS');
        fake.accounts.set(COMPANY, subscribedAccount());
        const preview = parse(await call(seats, 'POST', { seats: 1 }));
        expect(preview).toMatchObject({ seatsBefore: 0, seatsAfter: 1, immediateChargeCents: 1000, nextInvoiceCents: 7000 });
    });

    it('PATCH enable: refuses on a trial (402), grows the provider quantity only when paid seats are used up, then shrinks on disable', async () => {
        fake.accounts.set(COMPANY, accountRow());
        const trial = await call(seats, 'PATCH', { userId: 'u-a', enabled: true });
        expect(trial.statusCode).toBe(402);
        expect(parse(trial)).toMatchObject({ code: 'SUBSCRIPTION_INACTIVE', upgradePath: '/settings?section=billing', billing: { subscriptionStatus: 'trialing' } });
        expect(parse(await call(seats, 'PATCH', { userId: 'ghost', enabled: true })).code).toBe('USER');

        fake.accounts.set(COMPANY, { ...subscribedAccount(), paid_metrc_seats: 1 });
        // First seat fits in the one already paid: no provider call.
        let res = parse(await call(seats, 'PATCH', { userId: 'u-a', enabled: true }));
        expect(res).toMatchObject({ invoiceId: null, paidImmediately: false, seats: { paidSeats: 1, assignedSeats: 1 } });
        expect(mockState().calls.filter(c => c.method === 'updateMetrcSeatQuantity')).toHaveLength(0);
        // Second seat exceeds what is paid: quantity goes to 2, invoiced immediately.
        res = parse(await call(seats, 'PATCH', { userId: 'u-b', enabled: true }));
        expect(res).toMatchObject({ paidImmediately: true, seats: { paidSeats: 2, assignedSeats: 2 } });
        expect(res.invoiceId).toMatch(/^mock_in_seat_/);
        expect(mockState().calls.at(-1)).toMatchObject({ method: 'updateMetrcSeatQuantity', args: { seatsAfter: 2, providerItems: { workspaceItemId: 'si_ws' } } });
        expect(fake.accounts.get(COMPANY)!.provider_metadata.items).toMatchObject({ workspaceItemId: 'si_ws', seatItemId: `mock_si_seat_${COMPANY}` });
        expect(res.seats.writers.map((w: { userId: string }) => w.userId).sort()).toEqual(['u-a', 'u-b']);
        // Re-enabling is a no-op.
        res = parse(await call(seats, 'PATCH', { userId: 'u-b', enabled: true }));
        expect(res.seats).toMatchObject({ paidSeats: 2, assignedSeats: 2 });
        expect(mockState().calls.filter(c => c.method === 'updateMetrcSeatQuantity')).toHaveLength(1);
        // Disable one: quantity drops to the assigned count.
        res = parse(await call(seats, 'PATCH', { userId: 'u-a', enabled: false }));
        expect(res.seats).toMatchObject({ paidSeats: 1, assignedSeats: 1 });
        expect(mockState().calls.at(-1)).toMatchObject({ method: 'updateMetrcSeatQuantity', args: { seatsAfter: 1 } });
        expect(fake.users.get('u-a')!.metrc_write_seat).toBe(false);
        expect(fake.users.get('u-b')!.metrc_write_seat).toBe(true);
    });

    it('PATCH on a grandfathered workspace flags the user without touching the provider', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered', subscription_status: 'active', plan_code: 'enterprise' }));
        const res = parse(await call(seats, 'PATCH', { userId: 'u-a', enabled: true }));
        expect(res.seats).toMatchObject({ paidSeats: 1, assignedSeats: 1, syncBillableReason: 'grandfathered' });
        expect(mockState().calls).toHaveLength(0);
        expect(fake.users.get('u-a')!.metrc_write_seat).toBe(true);
    });

    it('PATCH validates the body', async () => {
        fake.accounts.set(COMPANY, subscribedAccount());
        expect(parse(await call(seats, 'PATCH', { enabled: true })).code).toBe('USER');
        expect(parse(await call(seats, 'PATCH', { userId: 'u-a', enabled: 'yes' })).code).toBe('ENABLED');
        expect((await call(seats, 'DELETE')).statusCode).toBe(405);
    });
});
