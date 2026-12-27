/**
 * runBillingDaily with an in-memory store, the mock provider and a recording
 * email sink: trial expiry only without a payment method, reminders sent once
 * per day marker, auto-reload threshold / monthly cap / once per day, and the
 * annual plan's monthly grants.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/billingCron.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { accountRow, COMPANY, DAY_MS, OTHER_COMPANY, createFakeGrants } from './billingFakes';

const fake = await vi.hoisted(async () => (await import('./billingFakes')).createFakeBillingStore());
vi.mock('../utils/billingStore', () => fake.module);
vi.mock('../utils/db', () => ({ sql: async () => ({ rows: [] }), pool: {} }));

import { autoReloadDue, renderTrialReminderEmail, runBillingDaily, type BillingEmail } from '../utils/billingCron';
import { createMockProvider, mockCustomerId } from '../utils/payments/mock';
import type { CreditBalance } from '../../../shared/billing/types';

const NOW = new Date('2026-07-15T06:15:00.000Z');
const grants = createFakeGrants();
const emails: BillingEmail[] = [];
const balances = new Map<string, number>();
const balance = (available: number): CreditBalance => ({ availableMicrocredits: available, reservedMicrocredits: 0, trialRemainingMicrocredits: 0, includedRemainingMicrocredits: available, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000, lowCredit: available < 100_000, nextResetAt: null });
let mock = createMockProvider();

const run = (now = NOW) => runBillingDaily({
    now,
    grantCredits: grants.grantCredits,
    getCreditBalance: async (companyId) => balance(balances.get(companyId) ?? 500_000),
    provider: () => mock,
    sendEmail: async (email) => { emails.push(email); return { success: true }; },
});

/** A trial that started `elapsedDays` ago relative to NOW. */
const trial = (elapsedDays: number, overrides: Parameters<typeof accountRow>[0] = {}) =>
    accountRow({ trial_started_at: new Date(NOW.getTime() - elapsedDays * DAY_MS).toISOString(), trial_ends_at: new Date(NOW.getTime() + (14 - elapsedDays) * DAY_MS).toISOString(), ...overrides });

beforeEach(() => {
    fake.reset();
    grants.reset();
    emails.length = 0;
    balances.clear();
    mock = createMockProvider();
    process.env.URL = 'https://app.neurocann.test';
    delete process.env.CONTEXT;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('trial expiry', () => {
    it('expires trials past their end date only when no payment method is saved; grandfathered rows are never touched', async () => {
        fake.accounts.set('ended-no-card', trial(15, { company_id: 'ended-no-card' }));
        fake.accounts.set('ended-with-card', trial(15, { company_id: 'ended-with-card', provider_payment_method_token: 'pm_1' }));
        fake.accounts.set('still-running', trial(3, { company_id: 'still-running' }));
        fake.accounts.set('grandfathered', trial(40, { company_id: 'grandfathered', billing_mode: 'grandfathered' }));
        const result = await run();
        expect(result.expiredTrials).toBe(1);
        expect(fake.accounts.get('ended-no-card')!.subscription_status).toBe('trial_expired');
        expect(fake.accounts.get('ended-with-card')!.subscription_status).toBe('trialing');
        expect(fake.accounts.get('still-running')!.subscription_status).toBe('trialing');
        expect(fake.accounts.get('grandfathered')!.subscription_status).toBe('trialing');
        expect(result.errors).toEqual([]);
    });
});

describe('trial reminders', () => {
    it('sends the day-7, day-12 and day-14 emails once each as the trial advances', async () => {
        fake.accounts.set(COMPANY, trial(0));
        await run();
        expect(emails).toHaveLength(0);

        await run(new Date(NOW.getTime() + 7 * DAY_MS));
        expect(emails.map(e => e.subject)).toEqual(['One week into your neurocann trial — 7 days left']);
        expect(emails[0].to).toBe('owner@example.com');
        expect(emails[0].text).toContain('https://app.neurocann.test/settings?section=billing');
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialReminders).toEqual([7]);

        // Same day again: nothing new. Day 9: still nothing.
        await run(new Date(NOW.getTime() + 7 * DAY_MS + 3600_000));
        await run(new Date(NOW.getTime() + 9 * DAY_MS));
        expect(emails).toHaveLength(1);

        await run(new Date(NOW.getTime() + 12 * DAY_MS));
        expect(emails.at(-1)!.subject).toBe('2 days left on your neurocann trial');

        // Day 15: the trial expires in the same pass and the "ended" email goes out once.
        const late = await run(new Date(NOW.getTime() + 15 * DAY_MS));
        expect(late.expiredTrials).toBe(1);
        expect(emails.at(-1)!.subject).toBe('Your neurocann trial has ended — activate to keep writing');
        expect(emails.at(-1)!.text).toContain('read-only');
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialReminders).toEqual([7, 12, 14]);
        await run(new Date(NOW.getTime() + 16 * DAY_MS));
        expect(emails).toHaveLength(3);
    });

    it('a trial that skipped straight to day 13 gets only the latest due reminder, and no email without a billing address', async () => {
        fake.accounts.set(COMPANY, trial(13));
        fake.accounts.set(OTHER_COMPANY, trial(13, { company_id: OTHER_COMPANY, billing_email: null }));
        const result = await run();
        expect(emails.map(e => e.to)).toEqual(['owner@example.com']);
        expect(result).toMatchObject({ remindersSent: 1, remindersSkipped: 1 });
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialReminders).toEqual([12]);
    });

    it('does not mark a reminder sent when the email fails', async () => {
        fake.accounts.set(COMPANY, trial(8));
        const result = await runBillingDaily({ now: NOW, grantCredits: grants.grantCredits, getCreditBalance: async () => balance(1), provider: () => mock, sendEmail: async () => ({ success: false, error: 'smtp down' }) });
        expect(result.remindersSent).toBe(0);
        expect(result.errors[0]).toMatch(/smtp down/);
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialReminders).toBeUndefined();
    });

    it('renders the html variant with the link and escaped text', () => {
        const { html, subject } = renderTrialReminderEmail(12, { daysLeft: 1, appUrl: 'https://x.test', companyName: 'Farm & Co' });
        expect(subject).toBe('1 day left on your neurocann trial');
        expect(html).toContain('<a href="https://x.test/settings?section=billing"');
        expect(html).toContain('Farm &amp; Co');
    });
});

describe('auto-reload', () => {
    const reloader = (overrides: Parameters<typeof accountRow>[0] = {}) => accountRow({
        subscription_status: 'active', plan_code: 'workspace_monthly', provider_customer_id: mockCustomerId(COMPANY), provider_payment_method_token: 'mock_pm',
        auto_reload_enabled: true, auto_reload_pack_code: 'pack_25', auto_reload_threshold_microcredits: 200_000, auto_reload_monthly_cap_cents: 5000, ...overrides,
    });

    it('autoReloadDue explains every skip', () => {
        const ok = reloader();
        expect(autoReloadDue(ok, balance(100_000), NOW)).toEqual({ due: true, reason: 'below_threshold' });
        expect(autoReloadDue(ok, balance(200_000), NOW).reason).toBe('above_threshold');
        expect(autoReloadDue(reloader({ auto_reload_enabled: false }), balance(1), NOW).reason).toBe('disabled');
        expect(autoReloadDue(reloader({ auto_reload_pack_code: null }), balance(1), NOW).reason).toBe('no_pack');
        expect(autoReloadDue(reloader({ provider_payment_method_token: null }), balance(1), NOW).reason).toBe('no_payment_method');
        expect(autoReloadDue(reloader({ subscription_status: 'canceled' }), balance(1), NOW).reason).toBe('inactive');
        expect(autoReloadDue(reloader({ last_auto_reload_at: '2026-07-15T00:00:01.000Z' }), balance(1), NOW).reason).toBe('already_today');
        expect(autoReloadDue(reloader({ last_auto_reload_at: '2026-07-14T23:59:59.000Z' }), balance(1), NOW).due).toBe(true);
        expect(autoReloadDue(reloader({ auto_reload_spent_period_cents: 2600 }), balance(1), NOW).reason).toBe('monthly_cap');
        expect(autoReloadDue(reloader({ auto_reload_spent_period_cents: 2500 }), balance(1), NOW).due).toBe(true);
        // No explicit threshold → LOW_CREDIT_FRACTION (20%) of the monthly allowance.
        expect(autoReloadDue(reloader({ auto_reload_threshold_microcredits: null }), balance(199_999), NOW).due).toBe(true);
        expect(autoReloadDue(reloader({ auto_reload_threshold_microcredits: null }), balance(200_000), NOW).due).toBe(false);
    });

    it('charges once per day below the threshold, grants the pack with the charge id as key, records the invoice, and respects the cap', async () => {
        fake.accounts.set(COMPANY, reloader());
        balances.set(COMPANY, 50_000);
        let result = await run();
        expect(result).toMatchObject({ autoReloads: 1, autoReloadFailures: 0, errors: [] });
        expect(mock.state.calls.filter(c => c.method === 'chargeAutoReload')).toHaveLength(1);
        expect(mock.state.calls[0]).toMatchObject({ method: 'chargeAutoReload', args: { companyId: COMPANY, packCode: 'pack_25', idempotencyKey: `auto:${COMPANY}:2026-07-15` } });
        expect(grants.grants).toHaveLength(1);
        expect(grants.grants[0]).toMatchObject({ sourceType: 'auto_reload', microcredits: 2_500_000, metadata: { packCode: 'pack_25', autoReload: true } });
        expect(grants.grants[0].idempotencyKey).toBe(`pi:mock_ch_auto:${COMPANY}:2026-07-15`);
        expect(fake.invoices).toHaveLength(1);
        expect(fake.invoices[0]).toMatchObject({ kind: 'auto_reload', status: 'paid', total_cents: 2500 });
        expect(grants.grants[0].invoiceId).toBe(fake.invoices[0].id);
        expect(fake.accounts.get(COMPANY)).toMatchObject({ auto_reload_spent_period_cents: 2500, last_auto_reload_at: NOW.toISOString() });

        // Still low the same day: no second charge.
        result = await run(new Date(NOW.getTime() + 3600_000));
        expect(result.autoReloads).toBe(0);
        expect(grants.grants).toHaveLength(1);

        // Next day: second charge fits the $50 cap exactly.
        result = await run(new Date(NOW.getTime() + DAY_MS));
        expect(result.autoReloads).toBe(1);
        expect(fake.accounts.get(COMPANY)!.auto_reload_spent_period_cents).toBe(5000);

        // Day after: the cap is reached, so no charge until the period resets.
        result = await run(new Date(NOW.getTime() + 2 * DAY_MS));
        expect(result.autoReloads).toBe(0);
        expect(mock.state.calls.filter(c => c.method === 'chargeAutoReload')).toHaveLength(2);

        // Above the threshold: nothing, even on a fresh day with room under the cap.
        fake.accounts.get(COMPANY)!.auto_reload_spent_period_cents = 0;
        balances.set(COMPANY, 900_000);
        result = await run(new Date(NOW.getTime() + 3 * DAY_MS));
        expect(result.autoReloads).toBe(0);
    });

    it('records a failed charge without granting credits and does not retry until the next day', async () => {
        fake.accounts.set(COMPANY, reloader({ provider_payment_method_token: 'mock_pm_declined' }));
        balances.set(COMPANY, 1);
        const result = await run();
        expect(result).toMatchObject({ autoReloads: 0, autoReloadFailures: 1 });
        expect(grants.grants).toHaveLength(0);
        expect(fake.invoices[0]).toMatchObject({ kind: 'auto_reload', status: 'failed' });
        expect(fake.invoices[0].failure_reason).toBeTruthy();
        expect(fake.accounts.get(COMPANY)!.auto_reload_spent_period_cents).toBe(0);
        expect((await run(new Date(NOW.getTime() + 3600_000))).autoReloadFailures).toBe(0);
        expect(mock.state.calls.filter(c => c.method === 'chargeAutoReload')).toHaveLength(1);
    });
});

describe('annual plan monthly grants', () => {
    const annual = (overrides: Parameters<typeof accountRow>[0] = {}) => accountRow({
        subscription_status: 'active', plan_code: 'workspace_annual', current_period_start: '2026-01-10T00:00:00.000Z', current_period_end: '2027-01-10T00:00:00.000Z', ...overrides,
    });

    it('grants one included allowance per elapsed month after the first (which the invoice paid), idempotently', async () => {
        fake.accounts.set(COMPANY, annual());
        fake.accounts.set(OTHER_COMPANY, annual({ company_id: OTHER_COMPANY, plan_code: 'workspace_monthly' }));
        // 2026-07-15 is in month 6 of a period that started 2026-01-10: months 1..6 are due.
        let result = await run();
        expect(result.annualGrants).toBe(6);
        expect(grants.grants.map(g => g.idempotencyKey)).toEqual([1, 2, 3, 4, 5, 6].map(i => `annual:${COMPANY}:2026-01-10T00:00:00.000Z:m${i}`));
        expect(grants.grants[0]).toMatchObject({ sourceType: 'plan_monthly', microcredits: 1_000_000, expiresAt: '2026-03-10T00:00:00.000Z' });
        expect(fake.accounts.get(COMPANY)!.provider_metadata.annualMonthsGranted).toEqual({ '2026-01-10T00:00:00.000Z': 6 });

        result = await run();
        expect(result.annualGrants).toBe(0);
        expect(grants.grants).toHaveLength(6);

        result = await run(new Date('2026-08-10T06:15:00.000Z'));
        expect(result.annualGrants).toBe(1);
        expect(grants.grants.at(-1)!.idempotencyKey).toBe(`annual:${COMPANY}:2026-01-10T00:00:00.000Z:m7`);

        // Just before renewal: month 11 is the last; the last grant expires at period end.
        result = await run(new Date('2027-01-09T06:15:00.000Z'));
        expect(result.annualGrants).toBe(4);
        expect(grants.grants.at(-1)).toMatchObject({ idempotencyKey: `annual:${COMPANY}:2026-01-10T00:00:00.000Z:m11`, expiresAt: '2027-01-10T00:00:00.000Z' });
        expect(grants.grants).toHaveLength(11);
    });

    it('a new period (after renewal) starts its own counter', async () => {
        fake.accounts.set(COMPANY, annual({ provider_metadata: { annualMonthsGranted: { '2025-01-10T00:00:00.000Z': 11 } } }));
        const result = await run(new Date('2026-02-20T06:15:00.000Z'));
        expect(result.annualGrants).toBe(1);
        expect(fake.accounts.get(COMPANY)!.provider_metadata.annualMonthsGranted).toEqual({ '2026-01-10T00:00:00.000Z': 1 });
    });
});

describe('included credits top-up', () => {
    it('backfills starter credits for trials that never got them and skips rows that did or were withheld', async () => {
        fake.accounts.set('missing', trial(2, { company_id: 'missing' }));
        fake.accounts.set('granted', trial(2, { company_id: 'granted', provider_metadata: { trialGrantedAt: '2026-07-13T00:00:00.000Z' } }));
        fake.accounts.set('withheld', trial(2, { company_id: 'withheld', provider_metadata: { trialCreditsWithheld: 'disposable_email' } }));
        fake.accounts.set('expired', trial(20, { company_id: 'expired', subscription_status: 'trial_expired' }));
        const result = await run();
        expect(result).toMatchObject({ starterGrants: 1, enterpriseGrants: 0, errors: [] });
        expect(grants.grants).toEqual([expect.objectContaining({ companyId: 'missing', sourceType: 'trial', microcredits: 500_000, idempotencyKey: 'trial:missing' })]);
        expect(fake.accounts.get('missing')!.provider_metadata.trialGrantedAt).toBeTruthy();
        expect((await run()).starterGrants).toBe(0);
        expect(grants.grants).toHaveLength(1);
    });

    it('refreshes the enterprise allowance for grandfathered rows once per calendar month', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered', plan_code: 'enterprise', subscription_status: 'active', trial_ends_at: null, current_period_end: null }));
        let result = await run();
        expect(result).toMatchObject({ starterGrants: 0, enterpriseGrants: 1, errors: [] });
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'plan_monthly', microcredits: 5_000_000, idempotencyKey: `ent:${COMPANY}:2026-07`, expiresAt: '2026-08-01T00:00:00.000Z' })]);
        expect(fake.accounts.get(COMPANY)).toMatchObject({ included_monthly_microcredits: 5_000_000, current_period_end: null });

        result = await run(new Date('2026-07-31T06:15:00.000Z'));
        expect(result.enterpriseGrants).toBe(0);
        result = await run(new Date('2026-08-01T06:15:00.000Z'));
        expect(result.enterpriseGrants).toBe(1);
        expect(grants.grants.at(-1)).toMatchObject({ idempotencyKey: `ent:${COMPANY}:2026-08`, expiresAt: '2026-09-01T00:00:00.000Z' });
    });

    it('reports a failing top-up per company and carries on with the rest', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered', plan_code: 'enterprise', subscription_status: 'active' }));
        fake.accounts.set(OTHER_COMPANY, trial(1, { company_id: OTHER_COMPANY }));
        const result = await runBillingDaily({
            now: NOW,
            grantCredits: async (input) => { if (input.companyId === COMPANY) throw new Error('ledger down'); return grants.grantCredits(input); },
            getCreditBalance: async () => balance(500_000),
            provider: () => mock,
            sendEmail: async () => ({ success: true }),
        });
        expect(result.errors).toEqual([expect.stringContaining(`included credits company=${COMPANY}`)]);
        expect(result.starterGrants).toBe(1);
        expect(grants.grants.map(g => g.companyId)).toEqual([OTHER_COMPANY]);
    });
});
