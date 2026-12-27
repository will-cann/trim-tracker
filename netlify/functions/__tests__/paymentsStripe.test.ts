/**
 * Stripe adapter: checkout parameters, seat proration calls, and webhook
 * normalisation into NormalizedBillingEvent. The Stripe SDK is real for
 * signatures (webhooks.constructEvent / generateTestHeaderString) and faked
 * for API calls.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/paymentsStripe.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Stripe from 'stripe';
import { createStripeProvider, normalizeStripeEvent, type StripeConfig } from '../utils/payments/stripe';

const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
const WEBHOOK_SECRET = 'whsec_unit_test_secret';

const config: StripeConfig = {
    secretKey: 'sk_test_unit',
    webhookSecret: WEBHOOK_SECRET,
    prices: { workspace_monthly: 'price_ws_m', workspace_annual: 'price_ws_y', metrc_seat: 'price_seat', pack_25: 'price_p25', pack_100: 'price_p100', pack_250: 'price_p250' },
    portalConfiguration: undefined,
};

const real = new Stripe('sk_test_unit');

const api = {
    customers: { create: vi.fn() },
    checkout: { sessions: { create: vi.fn() } },
    billingPortal: { sessions: { create: vi.fn() } },
    subscriptionItems: { retrieve: vi.fn(), update: vi.fn(), create: vi.fn(), del: vi.fn() },
    invoices: { createPreview: vi.fn(), list: vi.fn() },
    paymentIntents: { create: vi.fn() },
    webhooks: real.webhooks,
};

const provider = () => createStripeProvider({ client: api as unknown as Stripe, config });

const signedEvent = (type: string, object: Record<string, unknown>, id = 'evt_1') => {
    const payload = JSON.stringify({ id, object: 'event', type, created: 1_700_000_000, data: { object } });
    const header = real.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
    return { body: Buffer.from(payload), headers: { 'stripe-signature': header } };
};

beforeEach(() => {
    for (const group of Object.values(api)) {
        if (group === real.webhooks) continue;
        for (const fn of Object.values(group as Record<string, unknown>)) {
            if (typeof fn === 'function' && 'mockReset' in fn) (fn as ReturnType<typeof vi.fn>).mockReset();
            else for (const inner of Object.values(fn as Record<string, ReturnType<typeof vi.fn>>)) inner.mockReset();
        }
    }
    api.customers.create.mockResolvedValue({ id: 'cus_new' });
    api.checkout.sessions.create.mockResolvedValue({ id: 'cs_1', url: 'https://checkout.stripe.com/c/cs_1' });
    api.billingPortal.sessions.create.mockResolvedValue({ url: 'https://billing.stripe.com/p/1' });
    api.invoices.list.mockResolvedValue({ data: [{ id: 'in_seat', status: 'paid' }] });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('subscription checkout', () => {
    it('creates a customer tagged with the company, adds the seat line only when seats > 0, and carries companyId on session + subscription metadata', async () => {
        const res = await provider().createSubscriptionCheckout({ companyId: COMPANY, planCode: 'workspace_monthly', metrcSeats: 0, customerEmail: 'o@x.com', existingCustomerId: null, successUrl: 'https://app/?billing=success', cancelUrl: 'https://app/?billing=cancel' });
        expect(res).toEqual({ checkoutUrl: 'https://checkout.stripe.com/c/cs_1', providerCustomerId: 'cus_new' });
        expect(api.customers.create).toHaveBeenCalledWith({ email: 'o@x.com', metadata: { companyId: COMPANY } }, { idempotencyKey: `cus:${COMPANY}` });
        const params = api.checkout.sessions.create.mock.calls[0][0];
        expect(params.mode).toBe('subscription');
        expect(params.customer).toBe('cus_new');
        expect(params.client_reference_id).toBe(COMPANY);
        expect(params.line_items).toEqual([{ price: 'price_ws_m', quantity: 1 }]);
        expect(params.metadata).toEqual({ companyId: COMPANY, planCode: 'workspace_monthly', metrcSeats: '0' });
        expect(params.subscription_data.metadata).toEqual({ companyId: COMPANY, planCode: 'workspace_monthly' });
        expect(params.automatic_tax).toEqual({ enabled: true });
        expect(params.allow_promotion_codes).toBe(true);
    });

    it('reuses an existing customer and adds the seat item with the requested quantity', async () => {
        await provider().createSubscriptionCheckout({ companyId: COMPANY, planCode: 'workspace_annual', metrcSeats: 3, customerEmail: null, existingCustomerId: 'cus_old', successUrl: 'https://a/s', cancelUrl: 'https://a/c' });
        expect(api.customers.create).not.toHaveBeenCalled();
        const params = api.checkout.sessions.create.mock.calls[0][0];
        expect(params.customer).toBe('cus_old');
        expect(params.line_items).toEqual([{ price: 'price_ws_y', quantity: 1 }, { price: 'price_seat', quantity: 3 }]);
    });

    it('refuses when the plan price is not configured', async () => {
        const p = createStripeProvider({ client: api as unknown as Stripe, config: { ...config, prices: { ...config.prices, workspace_monthly: undefined } } });
        await expect(p.createSubscriptionCheckout({ companyId: COMPANY, planCode: 'workspace_monthly', metrcSeats: 0, customerEmail: null, existingCustomerId: 'cus_old', successUrl: 'https://a/s', cancelUrl: 'https://a/c' }))
            .rejects.toThrow(/STRIPE_PRICE_WORKSPACE_MONTHLY/);
    });
});

describe('credit pack checkout', () => {
    it('is a one-time payment with pack metadata on the session, payment intent and generated invoice', async () => {
        await provider().createCreditTopUpCheckout({ companyId: COMPANY, packCode: 'pack_100', customerId: 'cus_old', customerEmail: null, successUrl: 'https://a/s', cancelUrl: 'https://a/c' });
        const params = api.checkout.sessions.create.mock.calls[0][0];
        expect(params.mode).toBe('payment');
        expect(params.customer).toBe('cus_old');
        expect(params.line_items).toEqual([{ price: 'price_p100', quantity: 1 }]);
        expect(params.metadata).toEqual({ companyId: COMPANY, packCode: 'pack_100' });
        expect(params.payment_intent_data.metadata).toEqual({ companyId: COMPANY, packCode: 'pack_100' });
        expect(params.invoice_creation).toEqual({ enabled: true, invoice_data: { metadata: { companyId: COMPANY, packCode: 'pack_100' } } });
    });

    it('offers the card the subscription saved (allow_redisplay "limited") so a pack purchase does not re-enter it', async () => {
        await provider().createCreditTopUpCheckout({ companyId: COMPANY, packCode: 'pack_100', customerId: 'cus_old', customerEmail: null, successUrl: 'https://a/s', cancelUrl: 'https://a/c' });
        const params = api.checkout.sessions.create.mock.calls[0][0];
        expect(params.customer).toBe('cus_old');
        expect(params.customer_update).toEqual({ address: 'auto', name: 'auto' });
        expect(params.saved_payment_method_options).toEqual({ allow_redisplay_filters: ['always', 'limited'] });
        expect(params.payment_intent_data.setup_future_usage).toBe('off_session');
        expect(params.customer_creation).toBeUndefined();
    });

    it('lets Checkout create the customer when there is none yet', async () => {
        await provider().createCreditTopUpCheckout({ companyId: COMPANY, packCode: 'pack_25', customerId: null, customerEmail: 'o@x.com', successUrl: 'https://a/s', cancelUrl: 'https://a/c' });
        const params = api.checkout.sessions.create.mock.calls[0][0];
        expect(params.customer).toBeUndefined();
        expect(params.customer_creation).toBe('always');
        expect(params.customer_email).toBe('o@x.com');
        expect(params.saved_payment_method_options).toBeUndefined();
    });
});

describe('Metrc seat quantity', () => {
    const base = { companyId: COMPANY, providerSubscriptionId: 'sub_1' };

    it('creates the seat item when the subscription has none, invoicing the proration right away', async () => {
        api.subscriptionItems.create.mockResolvedValue({ id: 'si_seat_new' });
        const res = await provider().updateMetrcSeatQuantity({ ...base, providerItems: { workspaceItemId: 'si_ws' }, seatsAfter: 1 });
        expect(api.subscriptionItems.create).toHaveBeenCalledWith({ subscription: 'sub_1', price: 'price_seat', quantity: 1, proration_behavior: 'always_invoice' });
        expect(api.subscriptionItems.update).not.toHaveBeenCalled();
        expect(res).toEqual({ invoiceId: 'in_seat', paidImmediately: true, providerItems: { workspaceItemId: 'si_ws', seatItemId: 'si_seat_new' } });
    });

    it('updates the quantity on an existing seat item and deletes it at zero', async () => {
        api.subscriptionItems.update.mockResolvedValue({ id: 'si_seat' });
        await provider().updateMetrcSeatQuantity({ ...base, providerItems: { workspaceItemId: 'si_ws', seatItemId: 'si_seat' }, seatsAfter: 4 });
        expect(api.subscriptionItems.update).toHaveBeenCalledWith('si_seat', { quantity: 4, proration_behavior: 'always_invoice' });

        api.subscriptionItems.del.mockResolvedValue({ id: 'si_seat', deleted: true });
        const res = await provider().updateMetrcSeatQuantity({ ...base, providerItems: { workspaceItemId: 'si_ws', seatItemId: 'si_seat' }, seatsAfter: 0 });
        expect(api.subscriptionItems.del).toHaveBeenCalledWith('si_seat', { proration_behavior: 'always_invoice' });
        expect(res.providerItems).toEqual({ workspaceItemId: 'si_ws' });
    });

    it('previews with the upcoming-invoice API and splits proration from the recurring charge', async () => {
        api.subscriptionItems.retrieve.mockResolvedValue({ id: 'si_seat', quantity: 1 });
        api.invoices.createPreview.mockResolvedValue({
            total: 7900,
            lines: { data: [
                { amount: 1000, parent: { subscription_item_details: { proration: true } }, period: { start: 1_700_000_000, end: 1_701_000_000 } },
                { amount: -100, parent: { subscription_item_details: { proration: true } }, period: { start: 1_700_000_000, end: 1_701_000_000 } },
                { amount: 5000, parent: { subscription_item_details: { proration: false } }, period: { start: 1_701_000_000, end: 1_703_000_000 } },
                { amount: 2000, parent: { subscription_item_details: { proration: false } }, period: { start: 1_701_000_000, end: 1_703_000_000 } },
            ] },
        });
        const preview = await provider().previewMetrcSeatChange({ ...base, providerItems: { seatItemId: 'si_seat' }, seatsAfter: 2 });
        expect(api.invoices.createPreview).toHaveBeenCalledWith({ subscription: 'sub_1', subscription_details: { items: [{ id: 'si_seat', quantity: 2 }], proration_behavior: 'always_invoice' } });
        expect(preview).toEqual({ seatsBefore: 1, seatsAfter: 2, immediateChargeCents: 900, nextInvoiceCents: 7000, nextInvoiceAt: new Date(1_701_000_000 * 1000).toISOString(), currency: 'usd' });
    });
});

describe('auto-reload charge', () => {
    it('charges the saved method off-session with the idempotency key and reports the charge id', async () => {
        api.paymentIntents.create.mockResolvedValue({ id: 'pi_1', status: 'succeeded', latest_charge: 'ch_1' });
        const res = await provider().chargeAutoReload({ companyId: COMPANY, providerCustomerId: 'cus_1', paymentMethodToken: 'pm_1', packCode: 'pack_25', idempotencyKey: 'auto:c:2026-01-01' });
        expect(res).toEqual({ status: 'succeeded', providerChargeId: 'ch_1' });
        const [params, opts] = api.paymentIntents.create.mock.calls[0];
        expect(params).toMatchObject({ amount: 2500, currency: 'usd', customer: 'cus_1', payment_method: 'pm_1', off_session: true, confirm: true, metadata: { companyId: COMPANY, packCode: 'pack_25', autoReload: '1' } });
        expect(opts).toEqual({ idempotencyKey: 'auto:c:2026-01-01' });
    });

    it('turns a decline into a failed result instead of throwing', async () => {
        api.paymentIntents.create.mockRejectedValue(Object.assign(new Error('Your card was declined.'), { payment_intent: { id: 'pi_bad', latest_charge: 'ch_bad' } }));
        const res = await provider().chargeAutoReload({ companyId: COMPANY, providerCustomerId: 'cus_1', paymentMethodToken: 'pm_1', packCode: 'pack_25', idempotencyKey: 'k' });
        expect(res).toEqual({ status: 'failed', providerChargeId: 'ch_bad', failureReason: 'Your card was declined.' });
    });
});

describe('parseWebhook', () => {
    it('rejects a missing or bad signature and a wrong secret', () => {
        const { body, headers } = signedEvent('invoice.paid', { id: 'in_1' });
        expect(provider().parseWebhook(body, {})).toBeNull();
        expect(provider().parseWebhook(body, { 'stripe-signature': 't=1,v1=deadbeef' })).toBeNull();
        expect(provider().parseWebhook(Buffer.from(body.toString() + ' '), headers)).toBeNull();
        const other = createStripeProvider({ client: api as unknown as Stripe, config: { ...config, webhookSecret: 'whsec_other' } });
        expect(other.parseWebhook(body, headers)).toBeNull();
    });

    it('refuses everything when no webhook secret is configured', () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { body, headers } = signedEvent('invoice.paid', { id: 'in_1' });
        const p = createStripeProvider({ client: api as unknown as Stripe, config: { ...config, webhookSecret: undefined } });
        expect(p.parseWebhook(body, headers)).toBeNull();
    });

    it('accepts a valid signature (header name case-insensitive) and normalises', () => {
        const { body, headers } = signedEvent('checkout.session.completed', { id: 'cs_1', mode: 'subscription', payment_status: 'paid', client_reference_id: COMPANY, customer: 'cus_1', subscription: 'sub_1', metadata: { companyId: COMPANY, planCode: 'workspace_monthly', metrcSeats: '2' } });
        const event = provider().parseWebhook(body, { 'Stripe-Signature': headers['stripe-signature'] });
        expect(event).toMatchObject({ provider: 'stripe', providerEventId: 'evt_1', type: 'checkout_completed', companyId: COMPANY, providerCustomerId: 'cus_1', providerSubscriptionId: 'sub_1', data: { checkoutKind: 'subscription', planCode: 'workspace_monthly', subscriptionStatus: 'active', metrcSeatQuantity: 2 } });
        expect(event!.occurredAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
    });
});

describe('normalizeStripeEvent', () => {
    const ev = (type: string, object: Record<string, unknown>) => normalizeStripeEvent(config, { id: 'evt_x', type, created: 1_700_000_000, data: { object } });

    it('credit pack checkout: paid → checkout_completed with packCode; unpaid (async) → ignored until async_payment_succeeded', () => {
        const paid = ev('checkout.session.completed', { id: 'cs_p', mode: 'payment', payment_status: 'paid', client_reference_id: COMPANY, customer: 'cus_1', metadata: { companyId: COMPANY, packCode: 'pack_100' } });
        expect(paid).toMatchObject({ type: 'checkout_completed', data: { checkoutKind: 'credit_pack', packCode: 'pack_100', raw: { sessionId: 'cs_p' } } });
        expect(paid.data.subscriptionStatus).toBeUndefined();
        const unpaid = ev('checkout.session.completed', { id: 'cs_p', mode: 'payment', payment_status: 'unpaid', metadata: { packCode: 'pack_100' } });
        expect(unpaid.type).toBe('ignored');
        const later = ev('checkout.session.async_payment_succeeded', { id: 'cs_p', mode: 'payment', payment_status: 'paid', metadata: { companyId: COMPANY, packCode: 'pack_100' } });
        expect(later.type).toBe('checkout_completed');
    });

    it('subscription events: plan from the workspace price, seats from the seat item, period from the items (new API) or the subscription (old API)', () => {
        const sub = {
            id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at_period_end: true, metadata: { companyId: COMPANY },
            items: { data: [
                { id: 'si_ws', price: { id: 'price_ws_y' }, quantity: 1, current_period_start: 1_700_000_000, current_period_end: 1_731_536_000 },
                { id: 'si_seat', price: { id: 'price_seat' }, quantity: 3 },
            ] },
        };
        const updated = ev('customer.subscription.updated', sub);
        expect(updated).toMatchObject({
            type: 'subscription_updated', companyId: COMPANY, providerCustomerId: 'cus_1', providerSubscriptionId: 'sub_1',
            data: { planCode: 'workspace_annual', subscriptionStatus: 'active', cancelAtPeriodEnd: true, metrcSeatQuantity: 3, providerItems: { workspaceItemId: 'si_ws', seatItemId: 'si_seat' }, currentPeriodStart: new Date(1_700_000_000 * 1000).toISOString(), currentPeriodEnd: new Date(1_731_536_000 * 1000).toISOString() },
        });
        const old = ev('customer.subscription.created', { id: 'sub_1', status: 'past_due', current_period_start: 1_600_000_000, current_period_end: 1_602_592_000, items: { data: [{ id: 'si_ws', price: { id: 'price_ws_m' } }] } });
        expect(old.data).toMatchObject({ planCode: 'workspace_monthly', subscriptionStatus: 'past_due', metrcSeatQuantity: 0, currentPeriodStart: new Date(1_600_000_000 * 1000).toISOString() });
        expect(ev('customer.subscription.deleted', sub)).toMatchObject({ type: 'subscription_deleted', data: { subscriptionStatus: 'canceled' } });
        expect(ev('customer.subscription.updated', { ...sub, status: 'incomplete' }).data.subscriptionStatus).toBeUndefined();
        expect(ev('customer.subscription.updated', { ...sub, status: 'unpaid' }).data.subscriptionStatus).toBe('unpaid');
    });

    it('invoice.paid: subscription invoice with company from the subscription metadata snapshot, period from the workspace line, charge from payments', () => {
        const invoice = {
            id: 'in_1', number: 'NC-0001', customer: 'cus_1', status: 'paid', subtotal: 7000, total: 7490, total_taxes: [{ amount: 490 }], hosted_invoice_url: 'https://inv/1',
            billing_reason: 'subscription_cycle', attempt_count: 1, status_transitions: { paid_at: 1_700_000_100 },
            parent: { subscription_details: { subscription: 'sub_1', metadata: { companyId: COMPANY, planCode: 'workspace_monthly' } } },
            payments: { data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1', charge: 'ch_1' } }] },
            lines: { data: [
                { description: 'Workspace', amount: 5000, quantity: 1, pricing: { price_details: { price: 'price_ws_m' }, unit_amount_decimal: '5000' }, period: { start: 1_700_000_000, end: 1_702_592_000 }, parent: { subscription_item_details: { proration: false } } },
                { description: '2 × Seat', amount: 2000, quantity: 2, pricing: { price_details: { price: 'price_seat' }, unit_amount_decimal: '1000' }, period: { start: 1_700_000_000, end: 1_702_592_000 }, parent: { subscription_item_details: { proration: false } } },
            ] },
        };
        const e = ev('invoice.paid', invoice);
        expect(e).toMatchObject({ type: 'invoice_paid', companyId: COMPANY, providerCustomerId: 'cus_1', providerSubscriptionId: 'sub_1' });
        expect(e.data.invoice).toEqual({
            providerInvoiceId: 'in_1', providerChargeId: 'ch_1', invoiceNumber: 'NC-0001', kind: 'subscription', status: 'paid', subtotalCents: 7000, taxCents: 490, totalCents: 7490,
            lineItems: [{ description: 'Workspace', quantity: 1, unitCents: 5000, totalCents: 5000 }, { description: '2 × Seat', quantity: 2, unitCents: 1000, totalCents: 2000 }],
            hostedInvoiceUrl: 'https://inv/1', periodStart: new Date(1_700_000_000 * 1000).toISOString(), periodEnd: new Date(1_702_592_000 * 1000).toISOString(),
            paidAt: new Date(1_700_000_100 * 1000).toISOString(), failureReason: null, attemptCount: 1, nextRetryAt: null,
        });
        expect(e.data.currentPeriodEnd).toBe(new Date(1_702_592_000 * 1000).toISOString());
    });

    it('classifies seat prorations, credit packs and auto-reloads', () => {
        const proration = ev('invoice.paid', { id: 'in_p', billing_reason: 'subscription_update', lines: { data: [{ amount: 900, proration: true, price: { id: 'price_seat' }, period: { start: 1, end: 2 } }] } });
        expect(proration.data.invoice!.kind).toBe('seat_proration');
        expect(proration.data.currentPeriodStart).toBeUndefined();
        const pack = ev('invoice.paid', { id: 'in_t', metadata: { packCode: 'pack_25', companyId: COMPANY }, lines: { data: [] } });
        expect(pack).toMatchObject({ companyId: COMPANY, data: { packCode: 'pack_25', invoice: { kind: 'credit_topup' } } });
        const packByPrice = ev('invoice.paid', { id: 'in_t2', lines: { data: [{ amount: 10000, price: { id: 'price_p100' } }] } });
        expect(packByPrice.data.invoice!.kind).toBe('credit_topup');
        const reload = ev('invoice.paid', { id: 'in_a', metadata: { autoReload: '1', packCode: 'pack_25' }, lines: { data: [] } });
        expect(reload.data.invoice!.kind).toBe('auto_reload');
    });

    it('invoice.payment_failed carries the failure, attempt count and next retry', () => {
        const e = ev('invoice.payment_failed', { id: 'in_f', customer: 'cus_1', status: 'open', attempt_count: 2, next_payment_attempt: 1_700_300_000, last_finalization_error: { message: 'Card declined' }, subscription: 'sub_1', lines: { data: [{ amount: 5000, price: { id: 'price_ws_m' }, period: { start: 1, end: 2 } }] } });
        expect(e).toMatchObject({ type: 'invoice_payment_failed', providerSubscriptionId: 'sub_1', data: { invoice: { status: 'failed', failureReason: 'Card declined', attemptCount: 2, nextRetryAt: new Date(1_700_300_000 * 1000).toISOString(), kind: 'subscription' } } });
    });

    it('payment methods: attached card / bank account, and customer default changes', () => {
        const card = ev('payment_method.attached', { id: 'pm_1', customer: 'cus_1', card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 } });
        expect(card).toMatchObject({ type: 'payment_method_updated', providerCustomerId: 'cus_1', data: { paymentMethodToken: 'pm_1', paymentMethod: { type: 'card', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 } } });
        const ach = ev('payment_method.attached', { id: 'pm_2', customer: 'cus_1', us_bank_account: { bank_name: 'Chase', last4: '6789' } });
        expect(ach.data.paymentMethod).toEqual({ type: 'ach', brand: 'Chase', last4: '6789' });
        const cust = ev('customer.updated', { id: 'cus_1', metadata: { companyId: COMPANY }, invoice_settings: { default_payment_method: 'pm_9' } });
        expect(cust).toMatchObject({ type: 'payment_method_updated', companyId: COMPANY, providerCustomerId: 'cus_1', data: { paymentMethodToken: 'pm_9' } });
        expect(cust.data.paymentMethod).toBeUndefined();
        expect(ev('customer.updated', { id: 'cus_1', invoice_settings: { default_payment_method: null } }).type).toBe('ignored');
    });

    it('charge.refunded points at the invoice; unknown types are ignored', () => {
        const r = ev('charge.refunded', { id: 'ch_1', customer: 'cus_1', invoice: 'in_1', refunded: true, amount_refunded: 5000 });
        expect(r).toMatchObject({ type: 'charge_refunded', providerCustomerId: 'cus_1', data: { invoice: { providerInvoiceId: 'in_1', providerChargeId: 'ch_1', status: 'refunded' } } });
        expect(ev('product.created', { id: 'prod_1' })).toMatchObject({ type: 'ignored', providerEventId: 'evt_x', data: { raw: { stripeType: 'product.created' } } });
    });
});
