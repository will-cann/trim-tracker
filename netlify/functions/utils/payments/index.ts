import type { PaymentProviderId } from '../../../../shared/billing/types';
import { createMockProvider } from './mock';
import type { BillingProvider } from './provider';
import { createStripeProvider, stripeConfigured } from './stripe';

export type { AutoReloadChargeOpts, AutoReloadChargeResult, BillingProvider, SeatChangeOpts, SeatChangeResult, SubscriptionCheckoutOpts, TopUpCheckoutOpts } from './provider';

/**
 * Which provider this deploy talks to. `BILLING_PROVIDER` wins; otherwise
 * Stripe when `STRIPE_SECRET_KEY` is set, else the mock (tests, local dev).
 * `DEFAULT_PAYMENT_PROVIDER` is what new billing_accounts rows are stamped
 * with (Polypay cutover wave 1 flips it without touching existing Stripe rows).
 */
export function configuredProviderId(env: NodeJS.ProcessEnv = process.env): PaymentProviderId {
    const explicit = (env.BILLING_PROVIDER || '').trim().toLowerCase();
    if (explicit === 'stripe' || explicit === 'mock' || explicit === 'polypay' || explicit === 'manual') return explicit;
    return stripeConfigured(env) ? 'stripe' : 'mock';
}

export function defaultPaymentProvider(env: NodeJS.ProcessEnv = process.env): PaymentProviderId {
    const explicit = (env.DEFAULT_PAYMENT_PROVIDER || '').trim().toLowerCase();
    if (explicit === 'stripe' || explicit === 'mock' || explicit === 'polypay' || explicit === 'manual') return explicit;
    return configuredProviderId(env);
}

/** True when a director can actually start a checkout on this deploy. */
export function providerConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
    const id = configuredProviderId(env);
    if (id === 'stripe') return stripeConfigured(env);
    if (id === 'mock') return true;
    return false;
}

let mockSingleton: BillingProvider | null = null;
let stripeSingleton: BillingProvider | null = null;

export function getBillingProvider(id: PaymentProviderId = configuredProviderId()): BillingProvider {
    switch (id) {
        case 'stripe':
            if (!stripeSingleton) stripeSingleton = createStripeProvider();
            return stripeSingleton;
        case 'mock':
            if (!mockSingleton) mockSingleton = createMockProvider();
            return mockSingleton;
        case 'polypay':
            throw new Error('Polypay billing is not implemented yet (see docs/briefs/self-serve-billing-brief.md §5 Phase B).');
        case 'manual':
            throw new Error('This workspace is billed manually; there is no payment provider to call.');
    }
}

/** Tests: drop cached providers so env changes take effect. */
export function resetBillingProviders(): void {
    mockSingleton = null;
    stripeSingleton = null;
}
