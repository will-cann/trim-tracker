/**
 * The "This period" window in shared/billing/period.ts.
 *
 * Run with:
 *     npx vitest run shared/billing/__tests__/period.test.ts
 */
import { describe, it, expect } from 'vitest';
import { billingPeriodFor, utcCalendarMonth } from '../period';
import { TRIAL_DAYS } from '../plans';

const NOW = new Date('2026-12-27T15:30:00.000Z');
const DAY_MS = 86_400_000;

describe('billingPeriodFor', () => {
    it('uses the trial window for a trialing company, not a rolling 30 days', () => {
        const trialEndsAt = new Date(NOW.getTime() + 11 * DAY_MS).toISOString();
        const period = billingPeriodFor({ subscriptionStatus: 'trialing', trialEndsAt, currentPeriodStart: null, currentPeriodEnd: null }, NOW);
        expect(period).toEqual({
            kind: 'trial',
            start: new Date(NOW.getTime() - (TRIAL_DAYS - 11) * DAY_MS).toISOString(),
            end: trialEndsAt,
        });
    });

    it('uses the provider period for a subscription', () => {
        const period = billingPeriodFor({ subscriptionStatus: 'active', trialEndsAt: null, currentPeriodStart: '2026-12-10T00:00:00Z', currentPeriodEnd: '2027-01-10T00:00:00Z' }, NOW);
        expect(period).toEqual({ kind: 'subscription', start: '2026-12-10T00:00:00.000Z', end: '2027-01-10T00:00:00.000Z' });
    });

    it('prefers the trial over a stale period while trialing, and the period over a stale trial end once subscribed', () => {
        const trialEndsAt = '2026-12-31T00:00:00.000Z';
        const trialing = billingPeriodFor({ subscriptionStatus: 'trialing', trialEndsAt, currentPeriodStart: '2026-12-10T00:00:00Z', currentPeriodEnd: '2027-01-10T00:00:00Z' }, NOW);
        expect(trialing.kind).toBe('trial');
        const active = billingPeriodFor({ subscriptionStatus: 'active', trialEndsAt, currentPeriodStart: '2026-12-10T00:00:00Z', currentPeriodEnd: '2027-01-10T00:00:00Z' }, NOW);
        expect(active.kind).toBe('subscription');
    });

    it('falls back to the UTC calendar month (the ent:<company>:<YYYY-MM> window) for everything else', () => {
        const month = { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' };
        expect(utcCalendarMonth(NOW)).toEqual(month);
        expect(billingPeriodFor({ subscriptionStatus: 'active', trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null }, NOW)).toEqual({ ...month, kind: 'calendar_month' });
        expect(billingPeriodFor({ subscriptionStatus: 'trial_expired', trialEndsAt: '2026-12-20T00:00:00Z', currentPeriodStart: null, currentPeriodEnd: null }, NOW)).toEqual({ ...month, kind: 'calendar_month' });
        expect(billingPeriodFor({ subscriptionStatus: 'trialing', trialEndsAt: null, currentPeriodStart: null, currentPeriodEnd: null }, NOW)).toEqual({ ...month, kind: 'calendar_month' });
    });

    it('ignores unparseable or inverted dates', () => {
        expect(billingPeriodFor({ subscriptionStatus: 'trialing', trialEndsAt: 'soon', currentPeriodStart: null, currentPeriodEnd: null }, NOW).kind).toBe('calendar_month');
        expect(billingPeriodFor({ subscriptionStatus: 'active', trialEndsAt: null, currentPeriodStart: '2027-01-10T00:00:00Z', currentPeriodEnd: '2026-12-10T00:00:00Z' }, NOW).kind).toBe('calendar_month');
    });
});
