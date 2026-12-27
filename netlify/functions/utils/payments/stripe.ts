import Stripe from 'stripe';
import { CREDIT_PACKS, PLANS, type CreditPackCode, type PlanCode } from '../../../../shared/billing/plans';
import type {
    BillingInvoiceKind,
    BillingInvoiceStatus,
    NormalizedBillingEvent,
    PaymentMethodSummary,
    ProrationPreview,
    SubscriptionStatus,
} from '../../../../shared/billing/types';
import { headerValue, type AutoReloadChargeOpts, type BillingProvider, type SeatChangeOpts, type SeatChangeResult, type SubscriptionCheckoutOpts, type TopUpCheckoutOpts } from './provider';

/**
 * Stripe implementation of `BillingProvider`. The only place that imports the
 * Stripe SDK. Catalog prices are configured through env (brief §5, plan §2.8):
 *
 *   STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET
 *   STRIPE_PRICE_WORKSPACE_MONTHLY, STRIPE_PRICE_WORKSPACE_ANNUAL   (recurring)
 *   STRIPE_PRICE_METRC_SEAT_MONTHLY                                 (recurring, quantity 0..100)
 *   STRIPE_PRICE_PACK_25, STRIPE_PRICE_PACK_100, STRIPE_PRICE_PACK_250 (one-time)
 *   STRIPE_PORTAL_CONFIGURATION                                     (optional)
 *
 * Webhook payloads are read structurally (`loosely typed`) on purpose: Stripe
 * moves fields between API versions (e.g. `current_period_*` moved from the
 * subscription to its items, `invoice.subscription` to `invoice.parent`), and a
 * signature-verified event should normalise on either shape rather than crash.
 */

export interface StripeConfig {
    secretKey: string | undefined;
    webhookSecret: string | undefined;
    prices: {
        workspace_monthly: string | undefined;
        workspace_annual: string | undefined;
        metrc_seat: string | undefined;
        pack_25: string | undefined;
        pack_100: string | undefined;
        pack_250: string | undefined;
    };
    portalConfiguration: string | undefined;
}

export function stripeConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StripeConfig {
    return {
        secretKey: env.STRIPE_SECRET_KEY || undefined,
        webhookSecret: env.STRIPE_WEBHOOK_SECRET || undefined,
        prices: {
            workspace_monthly: env.STRIPE_PRICE_WORKSPACE_MONTHLY || undefined,
            workspace_annual: env.STRIPE_PRICE_WORKSPACE_ANNUAL || undefined,
            metrc_seat: env.STRIPE_PRICE_METRC_SEAT_MONTHLY || undefined,
            pack_25: env.STRIPE_PRICE_PACK_25 || undefined,
            pack_100: env.STRIPE_PRICE_PACK_100 || undefined,
            pack_250: env.STRIPE_PRICE_PACK_250 || undefined,
        },
        portalConfiguration: env.STRIPE_PORTAL_CONFIGURATION || undefined,
    };
}

export const stripeConfigured = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env.STRIPE_SECRET_KEY);

/** Stripe price id → what it is in our catalog. */
function classifyPrice(config: StripeConfig, priceId: string | null | undefined): { kind: 'workspace'; planCode: 'workspace_monthly' | 'workspace_annual' } | { kind: 'seat' } | { kind: 'pack'; packCode: CreditPackCode } | null {
    if (!priceId) return null;
    const p = config.prices;
    if (priceId === p.workspace_monthly) return { kind: 'workspace', planCode: 'workspace_monthly' };
    if (priceId === p.workspace_annual) return { kind: 'workspace', planCode: 'workspace_annual' };
    if (priceId === p.metrc_seat) return { kind: 'seat' };
    if (priceId === p.pack_25) return { kind: 'pack', packCode: 'pack_25' };
    if (priceId === p.pack_100) return { kind: 'pack', packCode: 'pack_100' };
    if (priceId === p.pack_250) return { kind: 'pack', packCode: 'pack_250' };
    return null;
}

function requirePrice(config: StripeConfig, key: keyof StripeConfig['prices']): string {
    const id = config.prices[key];
    if (!id) throw new Error(`Stripe price for ${key} is not configured (set STRIPE_PRICE_${key.toUpperCase()}${key === 'metrc_seat' ? '_MONTHLY' : ''}).`);
    return id;
}

// ---------------------------------------------------------------------------
// Loose readers for webhook objects
// ---------------------------------------------------------------------------

type Loose = Record<string, any>;

const idOf = (v: unknown): string | null => {
    if (!v) return null;
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && typeof (v as Loose).id === 'string') return (v as Loose).id;
    return null;
};
const isoFromUnix = (v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) ? new Date(v * 1000).toISOString() : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);

const STATUS_MAP: Record<string, SubscriptionStatus | undefined> = {
    active: 'active',
    trialing: 'active',
    past_due: 'past_due',
    canceled: 'canceled',
    unpaid: 'unpaid',
    paused: 'unpaid',
    incomplete: undefined,
    incomplete_expired: 'canceled',
};

/** Line price id on either the old (`price.id`) or new (`pricing.price_details.price`) invoice line shape. */
const linePriceId = (line: Loose): string | null =>
    idOf(line.price) ?? str(line.pricing?.price_details?.price) ?? idOf(line.pricing?.price_details?.price) ?? null;

const lineIsProration = (line: Loose): boolean =>
    Boolean(line.proration) || Boolean(line.parent?.subscription_item_details?.proration);

type LineItemDto = { description: string; quantity: number; unitCents: number; totalCents: number };

function invoiceLineItems(inv: Loose): LineItemDto[] {
    const lines: Loose[] = Array.isArray(inv.lines?.data) ? inv.lines.data : [];
    return lines.map(l => {
        const quantity = int(l.quantity) ?? 1;
        const total = int(l.amount) ?? 0;
        const unit = int(l.pricing?.unit_amount_decimal) ?? int(l.price?.unit_amount) ?? (quantity ? Math.round(total / quantity) : total);
        return { description: str(l.description) ?? '', quantity, unitCents: unit, totalCents: total };
    });
}

function invoiceKind(config: StripeConfig, inv: Loose): { kind: BillingInvoiceKind; packCode?: CreditPackCode } {
    const meta: Loose = inv.metadata ?? {};
    const lines: Loose[] = Array.isArray(inv.lines?.data) ? inv.lines.data : [];
    if (meta.autoReload) return { kind: 'auto_reload', packCode: CREDIT_PACKS[meta.packCode as CreditPackCode] ? (meta.packCode as CreditPackCode) : undefined };
    if (CREDIT_PACKS[meta.packCode as CreditPackCode]) return { kind: 'credit_topup', packCode: meta.packCode as CreditPackCode };
    for (const l of lines) {
        const c = classifyPrice(config, linePriceId(l));
        if (c?.kind === 'pack') return { kind: 'credit_topup', packCode: c.packCode };
    }
    const hasWorkspaceLine = lines.some(l => classifyPrice(config, linePriceId(l))?.kind === 'workspace' && !lineIsProration(l));
    if (!hasWorkspaceLine && lines.length > 0 && lines.every(lineIsProration)) return { kind: 'seat_proration' };
    if (inv.billing_reason === 'subscription_update' && !hasWorkspaceLine) return { kind: 'seat_proration' };
    return { kind: 'subscription' };
}

function invoicePeriod(config: StripeConfig, inv: Loose): { start: string | null; end: string | null } {
    const lines: Loose[] = Array.isArray(inv.lines?.data) ? inv.lines.data : [];
    const workspace = lines.find(l => classifyPrice(config, linePriceId(l))?.kind === 'workspace' && !lineIsProration(l)) ?? lines.find(l => !lineIsProration(l)) ?? lines[0];
    if (workspace?.period) return { start: isoFromUnix(workspace.period.start), end: isoFromUnix(workspace.period.end) };
    return { start: isoFromUnix(inv.period_start), end: isoFromUnix(inv.period_end) };
}

function invoiceStatus(inv: Loose, eventType: string): BillingInvoiceStatus {
    if (eventType === 'invoice.payment_failed') return 'failed';
    if (eventType === 'invoice.paid' || eventType === 'invoice.payment_succeeded' || inv.paid === true) return 'paid';
    switch (inv.status) {
        case 'draft': return 'draft';
        case 'open': return 'open';
        case 'paid': return 'paid';
        case 'void': return 'void';
        case 'uncollectible': return 'failed';
        default: return 'open';
    }
}

function invoiceChargeId(inv: Loose): string | null {
    const direct = idOf(inv.charge);
    if (direct) return direct;
    const payments: Loose[] = Array.isArray(inv.payments?.data) ? inv.payments.data : [];
    for (const p of payments) {
        const charge = idOf(p.payment?.charge);
        if (charge) return charge;
        const pi = idOf(p.payment?.payment_intent);
        if (pi) return pi;
    }
    return idOf(inv.payment_intent);
}

function invoiceTaxCents(inv: Loose): number {
    if (Array.isArray(inv.total_taxes)) return inv.total_taxes.reduce((sum: number, t: Loose) => sum + (int(t.amount) ?? 0), 0);
    return int(inv.tax) ?? 0;
}

function normalizeInvoice(config: StripeConfig, inv: Loose, eventType: string): NonNullable<NormalizedBillingEvent['data']['invoice']> & { packCode?: CreditPackCode } {
    const { kind, packCode } = invoiceKind(config, inv);
    const period = invoicePeriod(config, inv);
    const failure = str(inv.last_finalization_error?.message) ?? str(inv.last_payment_error?.message) ?? null;
    return {
        providerInvoiceId: String(inv.id),
        providerChargeId: invoiceChargeId(inv),
        invoiceNumber: str(inv.number),
        kind,
        status: invoiceStatus(inv, eventType),
        subtotalCents: int(inv.subtotal),
        taxCents: invoiceTaxCents(inv),
        totalCents: int(inv.total),
        lineItems: invoiceLineItems(inv),
        hostedInvoiceUrl: str(inv.hosted_invoice_url),
        periodStart: period.start,
        periodEnd: period.end,
        paidAt: isoFromUnix(inv.status_transitions?.paid_at),
        failureReason: eventType === 'invoice.payment_failed' ? (failure ?? 'Payment failed') : failure,
        attemptCount: int(inv.attempt_count),
        nextRetryAt: isoFromUnix(inv.next_payment_attempt),
        ...(packCode ? { packCode } : {}),
    };
}

function subscriptionData(config: StripeConfig, sub: Loose): NormalizedBillingEvent['data'] {
    const items: Loose[] = Array.isArray(sub.items?.data) ? sub.items.data : [];
    const providerItems: Record<string, string> = {};
    let planCode: PlanCode | undefined;
    let metrcSeatQuantity = 0;
    let periodStart: string | null = isoFromUnix(sub.current_period_start);
    let periodEnd: string | null = isoFromUnix(sub.current_period_end);
    for (const item of items) {
        const c = classifyPrice(config, idOf(item.price));
        if (c?.kind === 'workspace') {
            planCode = c.planCode;
            if (typeof item.id === 'string') providerItems.workspaceItemId = item.id;
            periodStart = isoFromUnix(item.current_period_start) ?? periodStart;
            periodEnd = isoFromUnix(item.current_period_end) ?? periodEnd;
        } else if (c?.kind === 'seat') {
            if (typeof item.id === 'string') providerItems.seatItemId = item.id;
            metrcSeatQuantity = int(item.quantity) ?? 0;
        }
    }
    if (!planCode && typeof sub.metadata?.planCode === 'string' && PLANS[sub.metadata.planCode as keyof typeof PLANS]) {
        planCode = sub.metadata.planCode as PlanCode;
    }
    const status = STATUS_MAP[String(sub.status)];
    return {
        ...(planCode ? { planCode } : {}),
        ...(status ? { subscriptionStatus: status } : {}),
        ...(periodStart ? { currentPeriodStart: periodStart } : {}),
        ...(periodEnd ? { currentPeriodEnd: periodEnd } : {}),
        cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
        metrcSeatQuantity,
        providerItems,
    };
}

function paymentMethodSummary(pm: Loose): PaymentMethodSummary | null {
    if (pm.card) {
        return { type: 'card', brand: str(pm.card.brand) ?? undefined, last4: str(pm.card.last4) ?? undefined, expMonth: int(pm.card.exp_month) ?? undefined, expYear: int(pm.card.exp_year) ?? undefined };
    }
    if (pm.us_bank_account) {
        return { type: 'ach', brand: str(pm.us_bank_account.bank_name) ?? undefined, last4: str(pm.us_bank_account.last4) ?? undefined };
    }
    return null;
}

/** Pure normaliser (exported for tests): a verified Stripe event → provider-neutral event. */
export function normalizeStripeEvent(config: StripeConfig, event: Stripe.Event | Loose): NormalizedBillingEvent {
    const obj: Loose = (event as Loose).data?.object ?? {};
    const base = {
        provider: 'stripe' as const,
        providerEventId: String((event as Loose).id),
        occurredAt: isoFromUnix((event as Loose).created) ?? new Date().toISOString(),
    };
    const ignored = (reason: string): NormalizedBillingEvent => ({
        ...base, type: 'ignored', companyId: null, providerCustomerId: null, providerSubscriptionId: null, data: { raw: { stripeType: (event as Loose).type, reason } },
    });
    const type = String((event as Loose).type);

    switch (type) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
            const meta: Loose = obj.metadata ?? {};
            const paid = obj.payment_status === 'paid' || obj.payment_status === 'no_payment_required';
            const checkoutKind: 'subscription' | 'credit_pack' = obj.mode === 'subscription' ? 'subscription' : 'credit_pack';
            if (checkoutKind === 'credit_pack' && !paid) return ignored('credit pack checkout not paid yet');
            const packCode = CREDIT_PACKS[meta.packCode as CreditPackCode] ? (meta.packCode as CreditPackCode) : undefined;
            const planCode = PLANS[meta.planCode as keyof typeof PLANS] ? (meta.planCode as PlanCode) : undefined;
            const seats = int(meta.metrcSeats);
            return {
                ...base,
                type: 'checkout_completed',
                companyId: str(obj.client_reference_id) ?? str(meta.companyId),
                providerCustomerId: idOf(obj.customer),
                providerSubscriptionId: idOf(obj.subscription),
                data: {
                    checkoutKind,
                    ...(packCode ? { packCode } : {}),
                    ...(planCode ? { planCode } : {}),
                    ...(checkoutKind === 'subscription' && paid ? { subscriptionStatus: 'active' as const } : {}),
                    ...(seats !== null ? { metrcSeatQuantity: seats } : {}),
                    raw: { stripeType: type, sessionId: obj.id, paymentStatus: obj.payment_status, invoiceId: idOf(obj.invoice) },
                },
            };
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted': {
            const data = subscriptionData(config, obj);
            return {
                ...base,
                type: type.endsWith('deleted') ? 'subscription_deleted' : 'subscription_updated',
                companyId: str(obj.metadata?.companyId),
                providerCustomerId: idOf(obj.customer),
                providerSubscriptionId: str(obj.id),
                data: { ...data, ...(type.endsWith('deleted') ? { subscriptionStatus: 'canceled' as const } : {}), raw: { stripeType: type, stripeStatus: obj.status } },
            };
        }
        case 'invoice.paid':
        case 'invoice.payment_succeeded':
        case 'invoice.payment_failed': {
            const { packCode, ...invoice } = normalizeInvoice(config, obj, type);
            const subMeta: Loose = obj.parent?.subscription_details?.metadata ?? obj.subscription_details?.metadata ?? {};
            return {
                ...base,
                type: type === 'invoice.payment_failed' ? 'invoice_payment_failed' : 'invoice_paid',
                companyId: str(subMeta.companyId) ?? str(obj.metadata?.companyId),
                providerCustomerId: idOf(obj.customer),
                providerSubscriptionId: idOf(obj.parent?.subscription_details?.subscription) ?? idOf(obj.subscription),
                data: {
                    invoice,
                    ...(packCode ? { packCode } : {}),
                    ...(invoice.kind === 'subscription' && invoice.periodStart ? { currentPeriodStart: invoice.periodStart } : {}),
                    ...(invoice.kind === 'subscription' && invoice.periodEnd ? { currentPeriodEnd: invoice.periodEnd } : {}),
                    raw: { stripeType: type, billingReason: obj.billing_reason },
                },
            };
        }
        case 'payment_method.attached': {
            return {
                ...base,
                type: 'payment_method_updated',
                companyId: str(obj.metadata?.companyId),
                providerCustomerId: idOf(obj.customer),
                providerSubscriptionId: null,
                data: { paymentMethod: paymentMethodSummary(obj), paymentMethodToken: str(obj.id), raw: { stripeType: type } },
            };
        }
        case 'customer.updated': {
            const token = idOf(obj.invoice_settings?.default_payment_method);
            if (!token) return ignored('customer.updated without a default payment method');
            const pm = typeof obj.invoice_settings?.default_payment_method === 'object' ? paymentMethodSummary(obj.invoice_settings.default_payment_method) : undefined;
            return {
                ...base,
                type: 'payment_method_updated',
                companyId: str(obj.metadata?.companyId),
                providerCustomerId: str(obj.id),
                providerSubscriptionId: null,
                data: { ...(pm !== undefined ? { paymentMethod: pm } : {}), paymentMethodToken: token, raw: { stripeType: type } },
            };
        }
        case 'charge.refunded': {
            const invoiceId = idOf(obj.invoice);
            return {
                ...base,
                type: 'charge_refunded',
                companyId: str(obj.metadata?.companyId),
                providerCustomerId: idOf(obj.customer),
                providerSubscriptionId: null,
                data: {
                    raw: { stripeType: type, chargeId: obj.id, invoiceId, amountRefunded: int(obj.amount_refunded), refunded: Boolean(obj.refunded) },
                    ...(invoiceId ? {
                        invoice: {
                            providerInvoiceId: invoiceId, providerChargeId: str(obj.id), invoiceNumber: null, kind: 'subscription' as const,
                            status: (obj.refunded ? 'refunded' : 'paid') as BillingInvoiceStatus,
                            subtotalCents: null, taxCents: 0, totalCents: null, lineItems: [], hostedInvoiceUrl: null,
                            periodStart: null, periodEnd: null, paidAt: null, failureReason: null, attemptCount: null, nextRetryAt: null,
                        },
                    } : {}),
                },
            };
        }
        default:
            return ignored('unhandled event type');
    }
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export interface StripeProviderOptions {
    client?: Stripe;
    config?: StripeConfig;
}

export function createStripeProvider(options: StripeProviderOptions = {}): BillingProvider {
    const config = options.config ?? stripeConfigFromEnv();
    let client: Stripe | null = options.client ?? null;
    const stripe = (): Stripe => {
        if (!client) {
            if (!config.secretKey) throw new Error('STRIPE_SECRET_KEY is not set; Stripe billing is unavailable on this server.');
            client = new Stripe(config.secretKey, { appInfo: { name: 'NeuroCann', url: 'https://neurocann.app' } });
        }
        return client;
    };

    const prorationFromPreview = (preview: Loose, seatsBefore: number, seatsAfter: number): ProrationPreview => {
        const lines: Loose[] = Array.isArray(preview.lines?.data) ? preview.lines.data : [];
        const immediate = lines.filter(lineIsProration).reduce((sum, l) => sum + (int(l.amount) ?? 0), 0);
        const recurring = lines.filter(l => !lineIsProration(l)).reduce((sum, l) => sum + (int(l.amount) ?? 0), 0);
        const recurringLine = lines.find(l => !lineIsProration(l));
        return {
            seatsBefore,
            seatsAfter,
            immediateChargeCents: Math.max(0, immediate),
            nextInvoiceCents: recurring,
            nextInvoiceAt: isoFromUnix(recurringLine?.period?.start) ?? isoFromUnix(preview.next_payment_attempt) ?? isoFromUnix(preview.period_end),
            currency: 'usd',
        };
    };

    const seatsBeforeFor = async (opts: SeatChangeOpts): Promise<number> => {
        const seatItemId = opts.providerItems.seatItemId;
        if (!seatItemId) return 0;
        const item = await stripe().subscriptionItems.retrieve(seatItemId);
        return item.quantity ?? 0;
    };

    return {
        id: 'stripe',

        async createSubscriptionCheckout(opts: SubscriptionCheckoutOpts) {
            const workspacePrice = requirePrice(config, opts.planCode);
            let customerId = opts.existingCustomerId;
            if (!customerId) {
                const customer = await stripe().customers.create(
                    { ...(opts.customerEmail ? { email: opts.customerEmail } : {}), metadata: { companyId: opts.companyId } },
                    { idempotencyKey: `cus:${opts.companyId}` },
                );
                customerId = customer.id;
            }
            const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: workspacePrice, quantity: 1 }];
            if (opts.metrcSeats > 0) lineItems.push({ price: requirePrice(config, 'metrc_seat'), quantity: opts.metrcSeats });
            const session = await stripe().checkout.sessions.create({
                mode: 'subscription',
                customer: customerId,
                client_reference_id: opts.companyId,
                line_items: lineItems,
                metadata: { companyId: opts.companyId, planCode: opts.planCode, metrcSeats: String(opts.metrcSeats) },
                subscription_data: { metadata: { companyId: opts.companyId, planCode: opts.planCode } },
                automatic_tax: { enabled: true },
                customer_update: { address: 'auto', name: 'auto' },
                tax_id_collection: { enabled: true },
                allow_promotion_codes: true,
                success_url: opts.successUrl,
                cancel_url: opts.cancelUrl,
            });
            if (!session.url) throw new Error('Stripe did not return a checkout URL.');
            return { checkoutUrl: session.url, providerCustomerId: customerId };
        },

        async createBillingPortalSession({ providerCustomerId, returnUrl }) {
            const session = await stripe().billingPortal.sessions.create({
                customer: providerCustomerId,
                return_url: returnUrl,
                ...(config.portalConfiguration ? { configuration: config.portalConfiguration } : {}),
            });
            return { portalUrl: session.url };
        },

        async previewMetrcSeatChange(opts: SeatChangeOpts) {
            const seatsBefore = await seatsBeforeFor(opts);
            const seatItemId = opts.providerItems.seatItemId;
            const item: Stripe.InvoiceCreatePreviewParams.SubscriptionDetails.Item = seatItemId
                ? (opts.seatsAfter === 0 ? { id: seatItemId, deleted: true } : { id: seatItemId, quantity: opts.seatsAfter })
                : { price: requirePrice(config, 'metrc_seat'), quantity: opts.seatsAfter };
            const preview = await stripe().invoices.createPreview({
                subscription: opts.providerSubscriptionId,
                subscription_details: { items: [item], proration_behavior: 'always_invoice' },
            });
            return prorationFromPreview(preview as unknown as Loose, seatsBefore, opts.seatsAfter);
        },

        async updateMetrcSeatQuantity(opts: SeatChangeOpts): Promise<SeatChangeResult> {
            const providerItems = { ...opts.providerItems };
            const seatItemId = providerItems.seatItemId;
            const shared = { proration_behavior: 'always_invoice' as const };
            if (seatItemId && opts.seatsAfter === 0) {
                await stripe().subscriptionItems.del(seatItemId, shared);
                delete providerItems.seatItemId;
            } else if (seatItemId) {
                await stripe().subscriptionItems.update(seatItemId, { quantity: opts.seatsAfter, ...shared });
            } else if (opts.seatsAfter > 0) {
                const created = await stripe().subscriptionItems.create({
                    subscription: opts.providerSubscriptionId,
                    price: requirePrice(config, 'metrc_seat'),
                    quantity: opts.seatsAfter,
                    ...shared,
                });
                providerItems.seatItemId = created.id;
            } else {
                return { paidImmediately: false, providerItems };
            }
            const latest = await stripe().invoices.list({ subscription: opts.providerSubscriptionId, limit: 1 });
            const invoice = latest.data[0];
            return {
                invoiceId: invoice?.id,
                paidImmediately: invoice?.status === 'paid',
                providerItems,
            };
        },

        async createCreditTopUpCheckout(opts: TopUpCheckoutOpts) {
            const price = requirePrice(config, opts.packCode);
            const metadata = { companyId: opts.companyId, packCode: opts.packCode };
            const session = await stripe().checkout.sessions.create({
                mode: 'payment',
                ...(opts.customerId
                    ? {
                        customer: opts.customerId,
                        customer_update: { address: 'auto', name: 'auto' },
                        // Offer the card already on file. The one the workspace
                        // subscription saved is `limited` (saved for that
                        // subscription, not explicitly for reuse), so it must be
                        // allowed explicitly or Checkout asks for the card again.
                        saved_payment_method_options: { allow_redisplay_filters: ['always', 'limited'] },
                    }
                    : { customer_creation: 'always', ...(opts.customerEmail ? { customer_email: opts.customerEmail } : {}) }),
                client_reference_id: opts.companyId,
                line_items: [{ price, quantity: 1 }],
                metadata,
                payment_intent_data: { metadata, setup_future_usage: 'off_session' },
                invoice_creation: { enabled: true, invoice_data: { metadata } },
                automatic_tax: { enabled: true },
                allow_promotion_codes: true,
                success_url: opts.successUrl,
                cancel_url: opts.cancelUrl,
            });
            if (!session.url) throw new Error('Stripe did not return a checkout URL.');
            return { checkoutUrl: session.url };
        },

        async chargeAutoReload(opts: AutoReloadChargeOpts) {
            const pack = CREDIT_PACKS[opts.packCode];
            try {
                const intent = await stripe().paymentIntents.create(
                    {
                        amount: pack.priceCents,
                        currency: 'usd',
                        customer: opts.providerCustomerId,
                        payment_method: opts.paymentMethodToken,
                        off_session: true,
                        confirm: true,
                        description: `${pack.name} (auto-reload)`,
                        metadata: { companyId: opts.companyId, packCode: opts.packCode, autoReload: '1' },
                    },
                    { idempotencyKey: opts.idempotencyKey },
                );
                const chargeId = idOf(intent.latest_charge) ?? intent.id;
                if (intent.status === 'succeeded') return { status: 'succeeded', providerChargeId: chargeId };
                if (intent.status === 'processing' || intent.status === 'requires_action' || intent.status === 'requires_confirmation') {
                    return { status: 'pending', providerChargeId: chargeId };
                }
                return { status: 'failed', providerChargeId: chargeId, failureReason: intent.last_payment_error?.message ?? `Payment ${intent.status}` };
            } catch (err) {
                const e = err as Loose;
                const chargeId = idOf(e?.payment_intent?.latest_charge) ?? str(e?.payment_intent?.id) ?? `failed:${opts.idempotencyKey}`;
                return { status: 'failed', providerChargeId: chargeId, failureReason: str(e?.message) ?? 'Payment failed' };
            }
        },

        parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>) {
            const signature = headerValue(headers, 'stripe-signature');
            if (!signature) {
                console.warn('[stripe-webhook] missing stripe-signature header');
                return null;
            }
            if (!config.webhookSecret) {
                console.error('[stripe-webhook] STRIPE_WEBHOOK_SECRET is not set; refusing to process events.');
                return null;
            }
            let event: Stripe.Event;
            try {
                event = stripe().webhooks.constructEvent(rawBody, signature, config.webhookSecret);
            } catch (err) {
                console.warn('[stripe-webhook] signature verification failed:', (err as Error).message);
                return null;
            }
            return normalizeStripeEvent(config, event);
        },
    };
}
