/**
 * utils/billing rules against an in-memory store:
 *   - applyBillingEvent is idempotent (replayed event ids are no-ops) and
 *     tolerates out-of-order delivery (invoice_paid before checkout_completed
 *     resolves by customer id; a stale subscription event cannot resurrect a
 *     canceled subscription),
 *   - the monthly included credits are granted once per invoice,
 *   - payment failure → past_due with a 7-day grace, paid → active again,
 *   - ensureBillingAccount grants the trial once (or withholds it for a disposable email),
 *   - ensureIncludedCredits backfills missing starter credits and gives
 *     enterprise / grandfathered rows one monthly allowance per UTC month,
 *   - the workspace gate refuses only when enforcing,
 *   - trial expiry and reminder scheduling.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/billingApply.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { accountRow, COMPANY, createFakeGrants, DAY_MS, OTHER_COMPANY } from './billingFakes';

const fake = await vi.hoisted(async () => (await import('./billingFakes')).createFakeBillingStore());
vi.mock('../utils/billingStore', () => fake.module);
vi.mock('../utils/db', () => ({ sql: async () => { throw Object.assign(new Error('no db'), { code: '42P01' }); }, pool: {} }));

import { applyBillingEvent, assertWorkspaceActive, enforcementFor, ensureBillingAccount, ensureIncludedCredits, expireTrials, markTrialReminderSent, trialReminderCandidates, workspaceBlock } from '../utils/billing';
import { mockCustomerId, mockEvent, mockPackCheckoutEvent, mockSubscriptionId } from '../utils/payments/mock';
import { ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS, TRIAL_MICROCREDITS } from '../../../shared/billing/plans';

const grants = createFakeGrants();
const deps = { grantCredits: grants.grantCredits };

beforeEach(() => {
    fake.reset();
    grants.reset();
    process.env.BILLING_SHADOW_MODE = 'false';
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.DEV_ENFORCE_BILLING;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('applyBillingEvent', () => {
    it('activates the workspace on checkout, grants the monthly credits once per invoice, and ignores replays', async () => {
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY) }));

        expect(await applyBillingEvent(mockEvent('checkout_completed', COMPANY), deps)).toEqual({ applied: true });
        let account = fake.accounts.get(COMPANY)!;
        expect(account).toMatchObject({ subscription_status: 'active', plan_code: 'workspace_monthly', provider_subscription_id: mockSubscriptionId(COMPANY), base_price_cents: 5000 });
        expect(account.provider_metadata.items).toEqual({ workspaceItemId: `mock_si_ws_${COMPANY}` });

        expect(await applyBillingEvent(mockEvent('invoice_paid', COMPANY), deps)).toEqual({ applied: true });
        expect(grants.grants).toHaveLength(1);
        expect(grants.grants[0]).toMatchObject({ companyId: COMPANY, sourceType: 'plan_monthly', microcredits: 1_000_000, idempotencyKey: `inv:mock_in_${COMPANY}_1`, invoiceId: 'inv-1' });
        account = fake.accounts.get(COMPANY)!;
        expect(account.current_period_end).toBe(grants.grants[0].expiresAt);
        expect(fake.invoices).toHaveLength(1);
        expect(fake.invoices[0]).toMatchObject({ kind: 'subscription', status: 'paid', total_cents: 5000 });

        // Exact replay (same event id): nothing happens.
        expect(await applyBillingEvent(mockEvent('invoice_paid', COMPANY), deps)).toEqual({ applied: false, reason: 'duplicate' });
        expect(grants.grants).toHaveLength(1);
        // A different delivery of the same invoice (e.g. invoice.payment_succeeded after invoice.paid): the grant key dedupes.
        expect(await applyBillingEvent(mockEvent('invoice_paid', COMPANY, { providerEventId: 'mock_evt_other_delivery' }), deps)).toEqual({ applied: true });
        expect(grants.grants).toHaveLength(1);
        expect(fake.invoices).toHaveLength(1);
        expect(fake.events.get(`mock_evt_invoice_paid_${COMPANY}_1`)!.status).toBe('processed');
    });

    it('resolves out-of-order events by customer id when checkout has not landed yet, then by subscription id', async () => {
        fake.accounts.set(COMPANY, accountRow({ provider_customer_id: mockCustomerId(COMPANY) }));
        const invoiceFirst = mockEvent('invoice_paid', COMPANY, { companyId: null });
        expect(await applyBillingEvent(invoiceFirst, deps)).toEqual({ applied: true });
        expect(fake.accounts.get(COMPANY)).toMatchObject({ subscription_status: 'active', provider_subscription_id: mockSubscriptionId(COMPANY) });
        expect(grants.grants).toHaveLength(1);

        const bySubscription = mockEvent('subscription_updated', COMPANY, { companyId: null, providerCustomerId: null, data: { subscriptionStatus: 'active', metrcSeatQuantity: 2, cancelAtPeriodEnd: false } });
        expect(await applyBillingEvent(bySubscription, deps)).toEqual({ applied: true });
        expect(fake.accounts.get(COMPANY)!.paid_metrc_seats).toBe(2);

        const nobody = mockEvent('invoice_paid', OTHER_COMPANY, { providerEventId: 'mock_evt_unknown' });
        expect(await applyBillingEvent(nobody, deps)).toEqual({ applied: false, reason: 'unknown_company' });
        expect(fake.events.get('mock_evt_unknown')).toMatchObject({ status: 'ignored' });
        expect(grants.grants).toHaveLength(1);
    });

    it('does not let a stale subscription_updated revive a canceled subscription', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', provider_subscription_id: mockSubscriptionId(COMPANY), paid_metrc_seats: 2 }));
        const t0 = new Date('2026-06-01T00:00:00Z');
        await applyBillingEvent(mockEvent('subscription_deleted', COMPANY, { occurredAt: new Date(t0.getTime() + 60_000).toISOString() }), deps);
        expect(fake.accounts.get(COMPANY)).toMatchObject({ subscription_status: 'canceled', paid_metrc_seats: 0 });
        const stale = mockEvent('subscription_updated', COMPANY, { providerEventId: 'mock_evt_stale', occurredAt: t0.toISOString() });
        const res = await applyBillingEvent(stale, deps);
        expect(res.applied).toBe(false);
        expect(res.reason).toMatch(/stale/);
        expect(fake.accounts.get(COMPANY)!.subscription_status).toBe('canceled');
        const fresh = mockEvent('subscription_updated', COMPANY, { providerEventId: 'mock_evt_fresh', occurredAt: new Date(t0.getTime() + 120_000).toISOString() });
        expect(await applyBillingEvent(fresh, deps)).toEqual({ applied: true });
        expect(fake.accounts.get(COMPANY)!.subscription_status).toBe('active');
    });

    it('moves to past_due with a 7-day grace on a failed invoice and back to active when it pays', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', provider_customer_id: mockCustomerId(COMPANY), provider_subscription_id: mockSubscriptionId(COMPANY) }));
        const failedAt = new Date('2026-06-10T12:00:00Z');
        await applyBillingEvent(mockEvent('invoice_payment_failed', COMPANY, { occurredAt: failedAt.toISOString() }), deps);
        const account = fake.accounts.get(COMPANY)!;
        expect(account.subscription_status).toBe('past_due');
        expect(account.grace_period_ends_at).toBe(new Date(failedAt.getTime() + 7 * DAY_MS).toISOString());
        expect(fake.invoices[0]).toMatchObject({ status: 'failed', failure_reason: 'Your card was declined.', attempt_count: 1 });
        expect(workspaceBlock(account, new Date(failedAt.getTime() + 3 * DAY_MS)).blocked).toBe(false);
        expect(workspaceBlock(account, new Date(failedAt.getTime() + 8 * DAY_MS))).toMatchObject({ blocked: true, code: 'SUBSCRIPTION_INACTIVE' });

        await applyBillingEvent(mockEvent('invoice_paid', COMPANY, { providerEventId: 'mock_evt_retry_paid' }), deps);
        expect(fake.accounts.get(COMPANY)).toMatchObject({ subscription_status: 'active', grace_period_ends_at: null });
        expect(fake.invoices).toHaveLength(1);
        expect(fake.invoices[0]).toMatchObject({ status: 'paid', failure_reason: null });
    });

    it('grants a purchased pack once per checkout session with a 12-month expiry, and records a payment method', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', provider_customer_id: mockCustomerId(COMPANY) }));
        expect(await applyBillingEvent(mockPackCheckoutEvent(COMPANY, 'pack_100'), deps)).toEqual({ applied: true });
        expect(grants.grants[0]).toMatchObject({ sourceType: 'topup_pack', microcredits: 10_500_000, idempotencyKey: `cs:mock_cs_pack_${COMPANY}_pack_100_1` });
        const expires = new Date(grants.grants[0].expiresAt!);
        const occurred = new Date(mockPackCheckoutEvent(COMPANY, 'pack_100').occurredAt);
        expect(expires.getUTCFullYear()).toBe(occurred.getUTCFullYear() + 1);
        expect(await applyBillingEvent(mockPackCheckoutEvent(COMPANY, 'pack_100'), deps)).toEqual({ applied: false, reason: 'duplicate' });
        expect(grants.grants).toHaveLength(1);

        await applyBillingEvent(mockEvent('payment_method_updated', COMPANY), deps);
        expect(fake.accounts.get(COMPANY)).toMatchObject({ provider_payment_method_token: 'mock_pm_4242', payment_method_summary: { type: 'card', last4: '4242' } });
    });

    it('marks the event failed and rethrows when the grant fails, so the provider retries', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', provider_customer_id: mockCustomerId(COMPANY) }));
        const boom = { grantCredits: async () => { throw new Error('ledger down'); } };
        await expect(applyBillingEvent(mockEvent('invoice_paid', COMPANY), boom)).rejects.toThrow('ledger down');
        expect(fake.events.get(`mock_evt_invoice_paid_${COMPANY}_1`)).toMatchObject({ status: 'failed', error: 'ledger down' });
        expect(await applyBillingEvent(mockEvent('ignored', COMPANY), deps)).toEqual({ applied: false, reason: 'ignored' });
    });
});

describe('ensureBillingAccount', () => {
    it('creates a trialing row and grants 500 trial credits exactly once', async () => {
        const first = await ensureBillingAccount(COMPANY, { billingEmail: 'o@x.com' }, deps);
        expect(first).toMatchObject({ subscription_status: 'trialing', plan_code: 'trial', billing_mode: 'self_serve', billing_email: 'o@x.com' });
        expect(new Date(first.trial_ends_at!).getTime() - Date.now()).toBeGreaterThan(13.9 * DAY_MS);
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'trial', microcredits: 500_000, idempotencyKey: `trial:${COMPANY}`, expiresAt: first.trial_ends_at })]);
        expect(first.provider_metadata.trialGrantedAt).toBeTruthy();

        const again = await ensureBillingAccount(COMPANY, { billingEmail: 'o@x.com' }, deps);
        expect(again.company_id).toBe(COMPANY);
        expect(grants.grants).toHaveLength(1);
    });

    it('grants the starter credits by default, with no options at all', async () => {
        await ensureBillingAccount(COMPANY, undefined, deps);
        expect(grants.grants).toHaveLength(1);
    });

    it('withholds the credits for a disposable email, records why, and keeps withholding on later calls and backfills', async () => {
        const row = await ensureBillingAccount(COMPANY, { withholdStarterCredits: 'disposable_email' }, deps);
        expect(row.subscription_status).toBe('trialing');
        expect(row.provider_metadata.trialCreditsWithheld).toBe('disposable_email');
        expect(grants.grants).toHaveLength(0);

        // A later plain call (billing-checkout) and the daily top-up both respect the marker.
        await ensureBillingAccount(COMPANY, {}, deps);
        const topUp = await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps);
        expect(topUp.starterGranted).toBe(false);
        expect(grants.grants).toHaveLength(0);
    });

    it('retries a starter grant that failed after the row was inserted', async () => {
        const boom = { grantCredits: async () => { throw new Error('ledger down'); } };
        await expect(ensureBillingAccount(COMPANY, {}, boom)).rejects.toThrow('ledger down');
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialGrantedAt).toBeUndefined();
        await ensureBillingAccount(COMPANY, {}, deps);
        expect(grants.grants).toHaveLength(1);
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialGrantedAt).toBeTruthy();
    });
});

describe('ensureIncludedCredits', () => {
    const MAY = new Date('2026-05-20T15:00:00Z');

    it('backfills a trialing row that never got its starter credits, once', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'trialing', plan_code: 'trial', trial_ends_at: new Date(MAY.getTime() + 10 * DAY_MS).toISOString() }));
        const first = await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY);
        expect(first).toMatchObject({ starterGranted: true, enterpriseGranted: false });
        expect(grants.grants).toEqual([expect.objectContaining({ sourceType: 'trial', microcredits: TRIAL_MICROCREDITS, idempotencyKey: `trial:${COMPANY}` })]);
        const second = await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY);
        expect(second.starterGranted).toBe(false);
        expect(grants.grants).toHaveLength(1);
    });

    it('does not hand starter credits to an active subscription or an expired trial', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', plan_code: 'workspace_monthly' }));
        expect((await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY)).starterGranted).toBe(false);
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'trial_expired', plan_code: 'trial' }));
        expect((await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY)).starterGranted).toBe(false);
        expect(grants.grants).toHaveLength(0);
    });

    it('gives a grandfathered (migration 072) account the enterprise allowance for the month and pins the included figure', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'grandfathered', plan_code: 'enterprise', subscription_status: 'active', included_monthly_microcredits: 1_000_000, current_period_end: null }));
        const out = await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY);
        expect(out).toMatchObject({ starterGranted: false, enterpriseGranted: true });
        expect(grants.grants).toEqual([expect.objectContaining({
            sourceType: 'plan_monthly',
            microcredits: ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS,
            idempotencyKey: `ent:${COMPANY}:2026-05`,
            expiresAt: '2026-06-01T00:00:00.000Z',
        })]);
        const account = fake.accounts.get(COMPANY)!;
        expect(account.included_monthly_microcredits).toBe(ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS);
        expect(account.provider_metadata.enterpriseGrantMonth).toBe('2026-05');
        // Billed outside the app: no Stripe period, so nothing for the UI to call "renews".
        expect(account.current_period_end).toBeNull();

        // Same month again: nothing. Next month: a fresh grant under a new key.
        expect((await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, new Date('2026-05-31T23:59:00Z'))).enterpriseGranted).toBe(false);
        expect(grants.grants).toHaveLength(1);
        const june = await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, new Date('2026-06-01T00:00:01Z'));
        expect(june.enterpriseGranted).toBe(true);
        expect(grants.grants[1]).toMatchObject({ idempotencyKey: `ent:${COMPANY}:2026-06`, expiresAt: '2026-07-01T00:00:00.000Z' });
    });

    it('treats enterprise_manual and internal rows the same, and leaves self-serve paid plans to invoice_paid', async () => {
        fake.accounts.set(COMPANY, accountRow({ billing_mode: 'enterprise_manual', plan_code: 'enterprise', subscription_status: 'active' }));
        fake.accounts.set(OTHER_COMPANY, accountRow({ company_id: OTHER_COMPANY, billing_mode: 'internal', plan_code: 'enterprise', subscription_status: 'active' }));
        expect((await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY)).enterpriseGranted).toBe(true);
        expect((await ensureIncludedCredits(fake.accounts.get(OTHER_COMPANY)!, deps, MAY)).enterpriseGranted).toBe(true);
        expect(grants.grants.map(g => g.companyId)).toEqual([COMPANY, OTHER_COMPANY]);

        grants.reset();
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active', plan_code: 'workspace_monthly' }));
        expect((await ensureIncludedCredits(fake.accounts.get(COMPANY)!, deps, MAY)).enterpriseGranted).toBe(false);
        expect(grants.grants).toHaveLength(0);
        expect(fake.accounts.get(COMPANY)!.included_monthly_microcredits).toBe(1_000_000);
    });
});

describe('workspace gate', () => {
    it('never refuses in shadow mode, for non-self-serve accounts or without a row', async () => {
        process.env.BILLING_SHADOW_MODE = 'true';
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'trial_expired' }));
        const gate = await assertWorkspaceActive(COMPANY);
        expect(gate.ok).toBe(true);
        expect(enforcementFor(fake.accounts.get(COMPANY)!)).toEqual({ shadowMode: true, writesAllowed: true, aiAllowed: true, metrcMutationsAllowed: true });

        process.env.BILLING_SHADOW_MODE = 'false';
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'trial_expired', billing_mode: 'grandfathered' }));
        expect((await assertWorkspaceActive(COMPANY)).ok).toBe(true);
        expect((await assertWorkspaceActive(OTHER_COMPANY)).ok).toBe(true);
    });

    it('refuses writes (not reads) for expired trials and inactive subscriptions when enforcing, with the 402 body', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'trial_expired', trial_ends_at: new Date(Date.now() - DAY_MS).toISOString() }));
        const gate = await assertWorkspaceActive(COMPANY);
        expect(gate.ok).toBe(false);
        if (!gate.ok) {
            expect(gate.statusCode).toBe(402);
            expect(gate.body).toMatchObject({ code: 'TRIAL_EXPIRED', upgradePath: '/settings?section=billing', billing: { subscriptionStatus: 'trial_expired' } });
        }
        expect((await assertWorkspaceActive(COMPANY, { write: false })).ok).toBe(true);
        for (const status of ['unpaid', 'canceled'] as const) {
            fake.accounts.set(COMPANY, accountRow({ subscription_status: status }));
            const g = await assertWorkspaceActive(COMPANY);
            expect(g.ok).toBe(false);
            if (!g.ok) expect(g.body.code).toBe('SUBSCRIPTION_INACTIVE');
        }
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'active' }));
        expect((await assertWorkspaceActive(COMPANY)).ok).toBe(true);
        expect(enforcementFor(fake.accounts.get(COMPANY)!).writesAllowed).toBe(true);
    });

    it('DEV_BYPASS_AUTH keeps shadow mode unless DEV_ENFORCE_BILLING is set', async () => {
        fake.accounts.set(COMPANY, accountRow({ subscription_status: 'canceled' }));
        process.env.DEV_BYPASS_AUTH = 'true';
        expect((await assertWorkspaceActive(COMPANY)).ok).toBe(true);
        process.env.DEV_ENFORCE_BILLING = 'true';
        expect((await assertWorkspaceActive(COMPANY)).ok).toBe(false);
    });
});

describe('trials', () => {
    it('expires only trials that ended without a payment method', async () => {
        const asOf = new Date('2026-07-01T06:15:00Z');
        fake.accounts.set('ended', accountRow({ company_id: 'ended', trial_ends_at: new Date(asOf.getTime() - DAY_MS).toISOString() }));
        fake.accounts.set('ended-with-card', accountRow({ company_id: 'ended-with-card', trial_ends_at: new Date(asOf.getTime() - DAY_MS).toISOString(), provider_payment_method_token: 'pm_1' }));
        fake.accounts.set('running', accountRow({ company_id: 'running', trial_ends_at: new Date(asOf.getTime() + DAY_MS).toISOString() }));
        fake.accounts.set('legacy', accountRow({ company_id: 'legacy', billing_mode: 'grandfathered', trial_ends_at: new Date(asOf.getTime() - DAY_MS).toISOString() }));
        expect(await expireTrials(asOf)).toBe(1);
        expect(fake.accounts.get('ended')!.subscription_status).toBe('trial_expired');
        expect(fake.accounts.get('ended-with-card')!.subscription_status).toBe('trialing');
        expect(fake.accounts.get('running')!.subscription_status).toBe('trialing');
        expect(fake.accounts.get('legacy')!.subscription_status).toBe('trialing');
        expect(await expireTrials(asOf)).toBe(0);
    });

    it('schedules day 7 / 12 / 14 reminders once each', async () => {
        const start = new Date('2026-07-01T00:00:00Z');
        const endsAt = new Date(start.getTime() + 14 * DAY_MS).toISOString();
        fake.accounts.set(COMPANY, accountRow({ trial_ends_at: endsAt, billing_email: 'o@x.com' }));
        const at = (day: number) => new Date(start.getTime() + day * DAY_MS + 6 * 3_600_000);
        expect(await trialReminderCandidates(at(3))).toEqual([]);
        expect(await trialReminderCandidates(at(7))).toEqual([{ companyId: COMPANY, day: 7, billingEmail: 'o@x.com' }]);
        await markTrialReminderSent(COMPANY, 7);
        expect(await trialReminderCandidates(at(8))).toEqual([]);
        expect(await trialReminderCandidates(at(12))).toEqual([{ companyId: COMPANY, day: 12, billingEmail: 'o@x.com' }]);
        await markTrialReminderSent(COMPANY, 12);
        await expireTrials(at(14));
        expect(await trialReminderCandidates(at(14))).toEqual([{ companyId: COMPANY, day: 14, billingEmail: 'o@x.com' }]);
        await markTrialReminderSent(COMPANY, 14);
        expect(await trialReminderCandidates(at(20))).toEqual([]);
        expect(fake.accounts.get(COMPANY)!.provider_metadata.trialReminders).toEqual([7, 12, 14]);
    });
});
