import type { CreditPackCode } from '../../../../shared/billing/plans';
import type { NormalizedBillingEvent, PaymentProviderId, ProrationPreview } from '../../../../shared/billing/types';

/**
 * Processor-agnostic billing adapter (brief §5). Only the modules in this
 * folder ever import a payment SDK; every handler, table and screen speaks
 * these types and `NormalizedBillingEvent`, so Stripe today and Polypay later
 * coexist per company row (`billing_accounts.payment_provider`).
 */

export type { PaymentProviderId } from '../../../../shared/billing/types';

export interface SubscriptionCheckoutOpts {
    companyId: string;
    planCode: 'workspace_monthly' | 'workspace_annual';
    metrcSeats: number;
    customerEmail: string | null;
    existingCustomerId: string | null;
    successUrl: string;
    cancelUrl: string;
}

export interface TopUpCheckoutOpts {
    companyId: string;
    packCode: CreditPackCode;
    customerId: string | null;
    customerEmail: string | null;
    successUrl: string;
    cancelUrl: string;
}

export interface SeatChangeOpts {
    companyId: string;
    providerSubscriptionId: string;
    /** Provider-side line item ids, e.g. `{ workspaceItemId, seatItemId }` from `billing_accounts.provider_metadata.items`. */
    providerItems: Record<string, string>;
    seatsAfter: number;
}

export interface AutoReloadChargeOpts {
    companyId: string;
    providerCustomerId: string;
    paymentMethodToken: string;
    packCode: CreditPackCode;
    idempotencyKey: string;
}

export interface SeatChangeResult {
    invoiceId?: string;
    paidImmediately: boolean;
    /** Item ids after the change (a seat item may have been created or removed); persist into `provider_metadata.items`. */
    providerItems?: Record<string, string>;
}

export interface AutoReloadChargeResult {
    status: 'succeeded' | 'pending' | 'failed';
    providerChargeId: string;
    failureReason?: string;
}

export interface BillingProvider {
    readonly id: PaymentProviderId;
    createSubscriptionCheckout(opts: SubscriptionCheckoutOpts): Promise<{ checkoutUrl: string; providerCustomerId: string }>;
    createBillingPortalSession(opts: { providerCustomerId: string; returnUrl: string }): Promise<{ portalUrl: string }>;
    previewMetrcSeatChange(opts: SeatChangeOpts): Promise<ProrationPreview>;
    updateMetrcSeatQuantity(opts: SeatChangeOpts): Promise<SeatChangeResult>;
    createCreditTopUpCheckout(opts: TopUpCheckoutOpts): Promise<{ checkoutUrl: string }>;
    chargeAutoReload(opts: AutoReloadChargeOpts): Promise<AutoReloadChargeResult>;
    /**
     * Verify and normalise a webhook delivery. `rawBody` must be the exact
     * bytes the provider signed (Netlify hands the body over as a string,
     * base64 when `isBase64Encoded`). Returns null when the signature fails.
     */
    parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): NormalizedBillingEvent | null;
}

/** Case-insensitive header lookup (Netlify lower-cases, tests and other runtimes may not). */
export function headerValue(headers: Record<string, string | undefined>, name: string): string | undefined {
    const direct = headers[name] ?? headers[name.toLowerCase()];
    if (direct !== undefined) return direct;
    const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase());
    return key ? headers[key] : undefined;
}
