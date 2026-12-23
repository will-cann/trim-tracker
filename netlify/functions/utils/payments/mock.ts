import { createHmac, timingSafeEqual } from 'node:crypto';
import { CREDIT_PACKS, METRC_SEAT, PLANS } from '../../../../shared/billing/plans';
import type { NormalizedBillingEvent, NormalizedBillingEventType, ProrationPreview } from '../../../../shared/billing/types';
import { headerValue, type AutoReloadChargeOpts, type BillingProvider, type SeatChangeOpts, type SubscriptionCheckoutOpts, type TopUpCheckoutOpts } from './provider';

/**
 * Deterministic in-memory provider for tests and local dev (`BILLING_PROVIDER=mock`).
 *
 * - Customers are `mock_cus_<companyId>`, subscriptions `mock_sub_<companyId>`.
 * - Checkout "URLs" point back into Settings → Billing with `mock_checkout=<kind>`
 *   so the UI round-trips without leaving the app.
 * - `parseWebhook` accepts a JSON `NormalizedBillingEvent` body. It must carry
 *   header `x-mock-signature`, either the shared `BILLING_MOCK_SECRET` itself
 *   or an HMAC-SHA256 hex of the body under that secret. With no secret
 *   configured, events are only accepted under `DEV_BYPASS_AUTH=true`.
 *
 * `mockEvent()` builds the events Stripe would send for a flow so a test or a
 * curl can drive `stripe-webhook` end to end without Stripe.
 */

export const mockCustomerId = (companyId: string) => `mock_cus_${companyId}`;
export const mockSubscriptionId = (companyId: string) => `mock_sub_${companyId}`;

const PATH_PREFIX = '/settings?section=billing';

export interface MockProviderState {
    seatQuantities: Map<string, number>;
    calls: Array<{ method: string; args: unknown }>;
}

export function createMockProvider(state: MockProviderState = { seatQuantities: new Map(), calls: [] }): BillingProvider & { state: MockProviderState } {
    const record = (method: string, args: unknown) => state.calls.push({ method, args });
    const seatsFor = (subscriptionId: string) => state.seatQuantities.get(subscriptionId) ?? 0;

    return {
        id: 'mock',
        state,

        async createSubscriptionCheckout(opts: SubscriptionCheckoutOpts) {
            record('createSubscriptionCheckout', opts);
            const customerId = opts.existingCustomerId ?? mockCustomerId(opts.companyId);
            const url = `${PATH_PREFIX}&mock_checkout=subscription&plan=${opts.planCode}&seats=${opts.metrcSeats}&session=mock_cs_${opts.companyId}`;
            return { checkoutUrl: url, providerCustomerId: customerId };
        },

        async createBillingPortalSession(opts) {
            record('createBillingPortalSession', opts);
            return { portalUrl: `${PATH_PREFIX}&mock_portal=1&customer=${encodeURIComponent(opts.providerCustomerId)}` };
        },

        async previewMetrcSeatChange(opts: SeatChangeOpts): Promise<ProrationPreview> {
            record('previewMetrcSeatChange', opts);
            const seatsBefore = seatsFor(opts.providerSubscriptionId);
            const delta = opts.seatsAfter - seatsBefore;
            // Half a month left in the cycle, so prorations are half price.
            const immediate = delta > 0 ? Math.round(delta * METRC_SEAT.priceCents * 0.5) : 0;
            const next = new Date();
            next.setUTCDate(next.getUTCDate() + 15);
            return {
                seatsBefore,
                seatsAfter: opts.seatsAfter,
                immediateChargeCents: immediate,
                nextInvoiceCents: PLANS.workspace_monthly.priceCents + opts.seatsAfter * METRC_SEAT.priceCents,
                nextInvoiceAt: next.toISOString(),
                currency: 'usd',
            };
        },

        async updateMetrcSeatQuantity(opts: SeatChangeOpts) {
            record('updateMetrcSeatQuantity', opts);
            const before = seatsFor(opts.providerSubscriptionId);
            state.seatQuantities.set(opts.providerSubscriptionId, opts.seatsAfter);
            const providerItems: Record<string, string> = { ...opts.providerItems, workspaceItemId: opts.providerItems.workspaceItemId ?? `mock_si_ws_${opts.companyId}` };
            if (opts.seatsAfter > 0) providerItems.seatItemId = providerItems.seatItemId ?? `mock_si_seat_${opts.companyId}`;
            else delete providerItems.seatItemId;
            const charged = opts.seatsAfter > before;
            return { invoiceId: charged ? `mock_in_seat_${opts.companyId}_${opts.seatsAfter}` : undefined, paidImmediately: charged, providerItems };
        },

        async createCreditTopUpCheckout(opts: TopUpCheckoutOpts) {
            record('createCreditTopUpCheckout', opts);
            return { checkoutUrl: `${PATH_PREFIX}&mock_checkout=credit_pack&pack=${opts.packCode}&session=mock_cs_pack_${opts.companyId}_${opts.packCode}` };
        },

        async chargeAutoReload(opts: AutoReloadChargeOpts) {
            record('chargeAutoReload', opts);
            if (opts.paymentMethodToken === 'mock_pm_declined') {
                return { status: 'failed' as const, providerChargeId: `mock_ch_failed_${opts.idempotencyKey}`, failureReason: 'Your card was declined.' };
            }
            return { status: 'succeeded' as const, providerChargeId: `mock_ch_${opts.idempotencyKey}` };
        },

        parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>) {
            const provided = headerValue(headers, 'x-mock-signature');
            const secret = process.env.BILLING_MOCK_SECRET;
            if (!secret) {
                if (process.env.DEV_BYPASS_AUTH !== 'true') {
                    console.error('[mock-webhook] BILLING_MOCK_SECRET is not set; refusing mock events.');
                    return null;
                }
            } else if (!provided || !mockSignatureValid(rawBody, provided, secret)) {
                console.warn('[mock-webhook] bad or missing x-mock-signature');
                return null;
            }
            let parsed: unknown;
            try {
                parsed = JSON.parse(rawBody.toString('utf8'));
            } catch {
                return null;
            }
            return isNormalizedEvent(parsed) ? { ...parsed, provider: 'mock' } : null;
        },
    };
}

export function mockSignature(rawBody: Buffer | string, secret: string): string {
    return createHmac('sha256', secret).update(rawBody).digest('hex');
}

function mockSignatureValid(rawBody: Buffer, provided: string, secret: string): boolean {
    const candidates = [secret, mockSignature(rawBody, secret)];
    const given = Buffer.from(provided);
    return candidates.some(c => {
        const expected = Buffer.from(c);
        return expected.length === given.length && timingSafeEqual(expected, given);
    });
}

const EVENT_TYPES: ReadonlySet<NormalizedBillingEventType> = new Set([
    'checkout_completed', 'subscription_updated', 'subscription_deleted', 'invoice_paid', 'invoice_payment_failed', 'payment_method_updated', 'charge_refunded', 'ignored',
]);

function isNormalizedEvent(v: unknown): v is NormalizedBillingEvent {
    if (!v || typeof v !== 'object') return false;
    const e = v as Record<string, unknown>;
    return typeof e.providerEventId === 'string' && e.providerEventId.length > 0
        && typeof e.type === 'string' && EVENT_TYPES.has(e.type as NormalizedBillingEventType)
        && typeof e.data === 'object' && e.data !== null;
}

/** Events the mock flow emits. `n` disambiguates event ids so replays can be tested explicitly. */
export function mockEvent(
    type: NormalizedBillingEventType,
    companyId: string,
    overrides: Partial<Omit<NormalizedBillingEvent, 'data'>> & { data?: NormalizedBillingEvent['data']; n?: number } = {},
): NormalizedBillingEvent {
    const { n = 1, data, ...rest } = overrides;
    const now = new Date();
    const periodEnd = new Date(now);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
    const defaults: Record<NormalizedBillingEventType, NormalizedBillingEvent['data']> = {
        checkout_completed: { checkoutKind: 'subscription', planCode: 'workspace_monthly', subscriptionStatus: 'active', metrcSeatQuantity: 0, providerItems: { workspaceItemId: `mock_si_ws_${companyId}` } },
        subscription_updated: { planCode: 'workspace_monthly', subscriptionStatus: 'active', currentPeriodStart: now.toISOString(), currentPeriodEnd: periodEnd.toISOString(), cancelAtPeriodEnd: false, metrcSeatQuantity: 0, providerItems: { workspaceItemId: `mock_si_ws_${companyId}` } },
        subscription_deleted: { subscriptionStatus: 'canceled', cancelAtPeriodEnd: false, metrcSeatQuantity: 0 },
        invoice_paid: {
            currentPeriodStart: now.toISOString(),
            currentPeriodEnd: periodEnd.toISOString(),
            invoice: {
                providerInvoiceId: `mock_in_${companyId}_${n}`, providerChargeId: `mock_ch_${companyId}_${n}`, invoiceNumber: `MOCK-${n}`, kind: 'subscription', status: 'paid',
                subtotalCents: PLANS.workspace_monthly.priceCents, taxCents: 0, totalCents: PLANS.workspace_monthly.priceCents,
                lineItems: [{ description: PLANS.workspace_monthly.name, quantity: 1, unitCents: PLANS.workspace_monthly.priceCents, totalCents: PLANS.workspace_monthly.priceCents }],
                hostedInvoiceUrl: null, periodStart: now.toISOString(), periodEnd: periodEnd.toISOString(), paidAt: now.toISOString(), failureReason: null, attemptCount: 1, nextRetryAt: null,
            },
        },
        invoice_payment_failed: {
            invoice: {
                providerInvoiceId: `mock_in_${companyId}_${n}`, providerChargeId: null, invoiceNumber: `MOCK-${n}`, kind: 'subscription', status: 'failed',
                subtotalCents: PLANS.workspace_monthly.priceCents, taxCents: 0, totalCents: PLANS.workspace_monthly.priceCents, lineItems: [],
                hostedInvoiceUrl: null, periodStart: now.toISOString(), periodEnd: periodEnd.toISOString(), paidAt: null, failureReason: 'Your card was declined.', attemptCount: 1,
                nextRetryAt: new Date(now.getTime() + 3 * 86_400_000).toISOString(),
            },
        },
        payment_method_updated: { paymentMethod: { type: 'card', brand: 'visa', last4: '4242', expMonth: 12, expYear: now.getUTCFullYear() + 3 }, paymentMethodToken: 'mock_pm_4242' },
        charge_refunded: {},
        ignored: {},
    };
    return {
        provider: 'mock',
        providerEventId: `mock_evt_${type}_${companyId}_${n}`,
        type,
        occurredAt: now.toISOString(),
        companyId,
        providerCustomerId: mockCustomerId(companyId),
        providerSubscriptionId: type === 'checkout_completed' && data?.checkoutKind === 'credit_pack' ? null : mockSubscriptionId(companyId),
        ...rest,
        data: data ?? defaults[type],
    };
}

/** A credit-pack checkout completion for the mock flow. */
export function mockPackCheckoutEvent(companyId: string, packCode: keyof typeof CREDIT_PACKS, n = 1): NormalizedBillingEvent {
    return mockEvent('checkout_completed', companyId, {
        providerEventId: `mock_evt_pack_${companyId}_${packCode}_${n}`,
        providerSubscriptionId: null,
        data: { checkoutKind: 'credit_pack', packCode, raw: { sessionId: `mock_cs_pack_${companyId}_${packCode}_${n}` } },
    });
}
