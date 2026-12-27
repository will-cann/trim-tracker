import { TRIAL_DAYS } from './plans';
import type { SubscriptionStatus } from './types';

/**
 * The usage window Settings → Billing labels "This period" and the default
 * range of `billing-credits` GET. Both sides derive it from the same account
 * fields so the label and the numbers under it always agree.
 *
 *   trialing      → the trial itself (trial_ends_at − TRIAL_DAYS … trial_ends_at)
 *   subscribed    → the provider's current_period_start … current_period_end
 *   anything else → the UTC calendar month `now` falls in, which is the window
 *                   `ensureIncludedCredits` keys the enterprise allowance on
 *                   (`ent:<companyId>:<YYYY-MM>`)
 */

export type BillingPeriodKind = 'trial' | 'subscription' | 'calendar_month';

export interface BillingPeriodInput {
    subscriptionStatus: SubscriptionStatus;
    trialEndsAt: string | null;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
}

export interface BillingPeriod { start: string; end: string; kind: BillingPeriodKind; }

const DAY_MS = 86_400_000;

const parse = (iso: string | null): number | null => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
};

export function utcCalendarMonth(now: Date): { start: string; end: string } {
    return {
        start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
        end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
    };
}

export function billingPeriodFor(input: BillingPeriodInput, now: Date = new Date()): BillingPeriod {
    const trialEnd = parse(input.trialEndsAt);
    if (input.subscriptionStatus === 'trialing' && trialEnd !== null) {
        return { start: new Date(trialEnd - TRIAL_DAYS * DAY_MS).toISOString(), end: new Date(trialEnd).toISOString(), kind: 'trial' };
    }
    const start = parse(input.currentPeriodStart);
    const end = parse(input.currentPeriodEnd);
    if (start !== null && end !== null && end > start) {
        return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), kind: 'subscription' };
    }
    return { ...utcCalendarMonth(now), kind: 'calendar_month' };
}
