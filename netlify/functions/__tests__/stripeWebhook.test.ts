/**
 * stripe-webhook handler end to end with the mock provider (the acceptance
 * flow from the plan): signature rejection, Netlify's base64 body, then
 * checkout_completed + invoice_paid → active with 1,000 included credits
 * granted once; re-posting is a no-op; a failing grant returns 500 so the
 * provider retries.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/stripeWebhook.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { accountRow, COMPANY, createFakeGrants } from './billingFakes';

const fake = await vi.hoisted(async () => (await import('./billingFakes')).createFakeBillingStore());
vi.mock('../utils/billingStore', () => fake.module);
vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        if (/FROM payment_webhook_events/.test(strings.join('?'))) {
            const e = fake.events.get(String(values[0]));
            return { rows: e ? [{ status: e.status }] : [] };
        }
        return { rows: [] };
    },
    pool: {},
}));

import { handler } from '../stripe-webhook';
import { setCreditEngine } from '../utils/billing';
import { resetBillingProviders } from '../utils/payments';
import { mockCustomerId, mockEvent, mockSignature } from '../utils/payments/mock';

const SECRET = 'mock-webhook-secret';
const grants = createFakeGrants();

function post(event: unknown, opts: { signature?: string | null; base64?: boolean } = {}) {
    const raw = JSON.stringify(event);
    const signature = opts.signature === undefined ? mockSignature(raw, SECRET) : opts.signature;
    return handler(
        {
            httpMethod: 'POST',
            headers: signature === null ? {} : { 'x-mock-signature': signature },
            body: opts.base64 ? Buffer.from(raw).toString('base64') : raw,
            isBase64Encoded: Boolean(opts.base64),
        } as Parameters<typeof handler>[0],
        {} as Parameters<typeof handler>[1],
    ) as Promise<{ statusCode: number; body: string }>;
}

beforeEach(() => {
    fake.reset();
    grants.reset();
    resetBillingProviders();
    process.env.BILLING_PROVIDER = 'mock';
    process.env.BILLING_MOCK_SECRET = SECRET;
    delete process.env.DEV_BYPASS_AUTH;
    setCreditEngine({ available: true, grantCredits: grants.grantCredits, getCreditBalance: async () => { throw new Error('unused'); }, getUsageBreakdown: async () => { throw new Error('unused'); } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('stripe-webhook', () => {
    it('rejects non-POST, empty bodies, and bad or missing signatures', async () => {
        expect((await handler({ httpMethod: 'GET', headers: {} } as Parameters<typeof handler>[0], {} as Parameters<typeof handler>[1]))!.statusCode).toBe(405);
        expect((await handler({ httpMethod: 'POST', headers: {}, body: '' } as Parameters<typeof handler>[0], {} as Parameters<typeof handler>[1]))!.statusCode).toBe(400);
        expect((await post(mockEvent('invoice_paid', COMPANY), { signature: null })).statusCode).toBe(400);
        expect((await post(mockEvent('invoice_paid', COMPANY), { signature: 'nope' })).statusCode).toBe(400);
        expect((await post({ not: 'an event' })).statusCode).toBe(400);
        expect(fake.events.size).toBe(0);
    });

    it('refuses mock events when no secret is configured outside dev bypass, accepts the shared secret itself as the signature', async () => {
        delete process.env.BILLING_MOCK_SECRET;
        expect((await post(mockEvent('invoice_paid', COMPANY), { signature: 'anything' })).statusCode).toBe(400);
        process.env.BILLING_MOCK_SECRET = SECRET;
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY) }));
        expect((await post(mockEvent('payment_method_updated', COMPANY), { signature: SECRET })).statusCode).toBe(200);
    });

    it('trial → checkout → invoice → active with 1,000 included credits granted once; replays are no-ops', async () => {
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY) }));

        const checkout = await post(mockEvent('checkout_completed', COMPANY), { base64: true });
        expect(checkout.statusCode).toBe(200);
        expect(JSON.parse(checkout.body)).toEqual({ received: true, applied: true });
        expect(fake.accounts.get(COMPANY)).toMatchObject({ subscription_status: 'active', plan_code: 'workspace_monthly' });

        const paid = await post(mockEvent('invoice_paid', COMPANY));
        expect(JSON.parse(paid.body)).toEqual({ received: true, applied: true });
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'plan_monthly', microcredits: 1_000_000, idempotencyKey: `inv:mock_in_${COMPANY}_1` })]);
        expect(fake.invoices).toHaveLength(1);

        const replay = await post(mockEvent('invoice_paid', COMPANY));
        expect(replay.statusCode).toBe(200);
        expect(JSON.parse(replay.body)).toEqual({ received: true, applied: false, reason: 'duplicate' });
        expect(grants.grants).toHaveLength(1);

        const ignored = await post(mockEvent('ignored', COMPANY));
        expect(JSON.parse(ignored.body)).toEqual({ received: true, applied: false, reason: 'ignored' });
    });

    it('returns 500 (so the provider retries) when applying fails, and records the failure on the event', async () => {
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY), subscription_status: 'active' }));
        setCreditEngine({ available: true, grantCredits: async () => { throw new Error('ledger down'); }, getCreditBalance: async () => { throw new Error('unused'); }, getUsageBreakdown: async () => { throw new Error('unused'); } });
        const res = await post(mockEvent('invoice_paid', COMPANY));
        expect(res.statusCode).toBe(500);
        expect(fake.events.get(`mock_evt_invoice_paid_${COMPANY}_1`)).toMatchObject({ status: 'failed', error: 'ledger down' });
        // The provider retries the same event id: a failed attempt is not a replay, so it is processed this time.
        setCreditEngine({ available: true, grantCredits: grants.grantCredits, getCreditBalance: async () => { throw new Error('unused'); }, getUsageBreakdown: async () => { throw new Error('unused'); } });
        const retry = await post(mockEvent('invoice_paid', COMPANY));
        expect(JSON.parse(retry.body)).toEqual({ received: true, applied: true });
        expect(grants.grants).toHaveLength(1);
        expect(fake.events.get(`mock_evt_invoice_paid_${COMPANY}_1`)!.status).toBe('processed');
        // ...and a further replay after success is a duplicate.
        expect(JSON.parse((await post(mockEvent('invoice_paid', COMPANY))).body).reason).toBe('duplicate');
    });
});
