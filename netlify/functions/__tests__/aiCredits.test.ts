/**
 * AI credit engine (utils/aiCredits.ts) against an in-memory fake of the
 * billing tables (aiCreditsFakeDb.ts). Covers shadow vs enforcing mode,
 * FIFO grant burn, refusal, settle-in-finally, idempotent grants, the
 * reaper, grant expiry, cache reconciliation and balance / usage reads.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/aiCredits.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeDb, missingTable } from './aiCreditsFakeDb';

const state = vi.hoisted(() => ({ db: null as unknown as { sql: (...a: any[]) => any; connect: (...a: any[]) => any; query: (...a: any[]) => any } }));
vi.mock('../utils/db', () => ({
    sql: (...a: unknown[]) => state.db.sql(...a),
    pool: { connect: (...a: unknown[]) => state.db.connect(...a), query: (...a: unknown[]) => state.db.query(...a) },
}));
const captureError = vi.fn();
vi.mock('../utils/sentry', () => ({ captureError: (...a: unknown[]) => captureError(...a), withSentry: (h: unknown) => h }));

import {
    AiCreditsError,
    billingErrorResponse,
    expireLapsedGrants,
    getCreditBalance,
    getUsageBreakdown,
    grantCredits,
    isShadowMode,
    reapStaleReservations,
    reconcileCachedBalances,
    releaseReservation,
    reserveCredits,
    settleCredits,
    withAiCredits,
} from '../utils/aiCredits';
import { MIN_CALL_MICROCREDITS, RESERVE_CEILINGS, microcreditsForUsage } from '../../../shared/billing/plans';

const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
const USER = 'u1';
let db: FakeDb;

const enforce = () => { process.env.BILLING_SHADOW_MODE = 'false'; delete process.env.DEV_BYPASS_AUTH; delete process.env.DEV_ENFORCE_BILLING; };
const shadow = () => { delete process.env.BILLING_SHADOW_MODE; };
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

beforeEach(() => {
    db = new FakeDb();
    state.db = db;
    captureError.mockReset();
    shadow();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.BILLING_SHADOW_MODE;
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.DEV_ENFORCE_BILLING;
});

describe('isShadowMode', () => {
    it('is on unless BILLING_SHADOW_MODE=false, and dev bypass keeps it on unless DEV_ENFORCE_BILLING=true', () => {
        expect(isShadowMode()).toBe(true);
        process.env.BILLING_SHADOW_MODE = 'true';
        expect(isShadowMode()).toBe(true);
        process.env.BILLING_SHADOW_MODE = 'false';
        expect(isShadowMode()).toBe(false);
        process.env.DEV_BYPASS_AUTH = 'true';
        expect(isShadowMode()).toBe(true);
        process.env.DEV_ENFORCE_BILLING = 'true';
        expect(isShadowMode()).toBe(false);
    });
});

describe('shadow mode', () => {
    it('logs reserve + settle rows flagged shadow and never refuses at zero balance', async () => {
        db.account(COMPANY, { cached_microcredit_balance: 0 });
        const out = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async (meter) => {
            meter.usage('claude-sonnet-5-5', { inputTokens: 2000, outputTokens: 500, cacheReadTokens: 18000 });
            return 'answer';
        });
        expect(out).toBe('answer');
        expect(db.grants).toHaveLength(0);
        const [reserve, settle] = db.ledger;
        expect(reserve).toMatchObject({ entry_type: 'reserve', shadow: true, settled: true, delta_microcredits: -RESERVE_CEILINGS.ai_chat, workflow: 'ai_chat', user_id: USER });
        expect(settle).toMatchObject({ entry_type: 'settle', shadow: true, model: 'claude-sonnet-5-5', input_tokens: 2000, output_tokens: 500, cache_read_tokens: 18000 });
        const expected = microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 2000, outputTokens: 500, cacheReadTokens: 18000 });
        expect(settle.metadata.chargedMicrocredits).toBe(expected);
        expect(settle.delta_microcredits).toBe(RESERVE_CEILINGS.ai_chat - expected);
        expect(db.lastTransaction().some(s => s.includes('FOR UPDATE'))).toBe(true);
    });

    it('still burns grants on settle so the displayed balance follows usage, while holding nothing during the call', async () => {
        db.account(COMPANY, { cached_microcredit_balance: 3_500_000 });
        const trial = db.grant(COMPANY, 'trial', 500_000, { expiresAt: hoursFromNow(24 * 10) });
        const monthly = db.grant(COMPANY, 'plan_monthly', 3_000_000, { expiresAt: hoursFromNow(24 * 20) });

        const during = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async (meter) => {
            meter.addMicrocredits(11_116);
            return getCreditBalance(COMPANY);
        });
        // Shadow reservations hold no balance while the call runs...
        expect(during.reservedMicrocredits).toBe(0);
        expect(during.availableMicrocredits).toBe(3_500_000);
        // ...but the settled charge is taken out of the grants, oldest-expiring first.
        expect(trial.remaining_microcredits).toBe(500_000 - 11_116);
        expect(monthly.remaining_microcredits).toBe(3_000_000);
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle).toMatchObject({ shadow: true, balance_after_microcredits: 3_500_000 - 11_116 });
        expect(settle.metadata.grants).toEqual([{ grantId: trial.id, sourceType: 'trial', microcredits: 11_116 }]);
        expect(db.accounts.get(COMPANY)!.cached_microcredit_balance).toBe(3_500_000 - 11_116);

        const after = await getCreditBalance(COMPANY);
        expect(after.availableMicrocredits).toBe(3_500_000 - 11_116);
        expect(after.trialRemainingMicrocredits).toBe(500_000 - 11_116);
        expect(after.includedRemainingMicrocredits).toBe(3_000_000);
    });

    it('records a shortfall instead of refusing when shadow usage outruns the grants', async () => {
        db.account(COMPANY, { cached_microcredit_balance: 1_000 });
        const trial = db.grant(COMPANY, 'trial', 1_000, { expiresAt: hoursFromNow(24) });
        const out = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async (meter) => { meter.addMicrocredits(4_000); return 'ok'; });
        expect(out).toBe('ok');
        expect(trial.remaining_microcredits).toBe(0);
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle.metadata.shortfallMicrocredits).toBe(3_000);
        expect((await getCreditBalance(COMPANY)).availableMicrocredits).toBe(0);
        // Still never refuses: the next call runs too.
        expect(await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async () => 'again')).toBe('again');
    });

    it('meters a company with no billing row and a grandfathered account the same way, even when enforcing', async () => {
        enforce();
        await withAiCredits({ companyId: 'no-row', userId: null, workflow: 'invoice_parse' }, async () => 1);
        db.account('grandpa', { billing_mode: 'grandfathered', cached_microcredit_balance: 0 });
        await withAiCredits({ companyId: 'grandpa', userId: null, workflow: 'invoice_parse' }, async () => 1);
        expect(db.ledger.filter(l => l.entry_type === 'reserve').every(l => l.shadow)).toBe(true);
        expect(db.ledger).toHaveLength(4);
    });
});

describe('enforcing', () => {
    beforeEach(enforce);

    it('burns grants FIFO: trial → expiring monthly allowance → rollover top-up', async () => {
        db.account(COMPANY);
        const topup = db.grant(COMPANY, 'topup_pack', 10_000, { expiresAt: null, createdAt: '2026-01-01T00:00:00.000Z' });
        const monthly = db.grant(COMPANY, 'plan_monthly', 5_000, { expiresAt: hoursFromNow(24 * 20) });
        const trial = db.grant(COMPANY, 'trial', 1_000, { expiresAt: hoursFromNow(24 * 3) });

        const settled = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async (meter) => {
            meter.addMicrocredits(3_000);
            return meter.reservation;
        });
        expect(settled?.shadow).toBe(false);
        expect(trial.remaining_microcredits).toBe(0);
        expect(monthly.remaining_microcredits).toBe(3_000);
        expect(topup.remaining_microcredits).toBe(10_000);

        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle.metadata.chargedMicrocredits).toBe(3_000);
        expect(settle.metadata.grants).toEqual([
            { grantId: trial.id, sourceType: 'trial', microcredits: 1_000 },
            { grantId: monthly.id, sourceType: 'plan_monthly', microcredits: 2_000 },
        ]);
        expect(settle.balance_after_microcredits).toBe(13_000);
        expect(db.accounts.get(COMPANY)!.cached_microcredit_balance).toBe(13_000);
        expect(db.ledger.find(l => l.entry_type === 'reserve')!.settled).toBe(true);
    });

    it('refuses with a 402 BillingErrorBody at zero balance and never runs the work', async () => {
        db.account(COMPANY, { subscription_status: 'active', trial_ends_at: null });
        const fn = vi.fn(async () => 'never');
        const err = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'pick_list_parse' }, fn).catch(e => e);
        expect(err).toBeInstanceOf(AiCreditsError);
        expect(fn).not.toHaveBeenCalled();
        expect(err.statusCode).toBe(402);
        expect(err.body).toMatchObject({
            code: 'INSUFFICIENT_CREDITS',
            upgradePath: '/settings?section=billing',
            billing: { subscriptionStatus: 'active', trialEndsAt: null, availableMicrocredits: 0, requiredMicrocredits: MIN_CALL_MICROCREDITS, workflow: 'pick_list_parse' },
        });
        const res = billingErrorResponse(err);
        expect(res.statusCode).toBe(402);
        expect(JSON.parse(res.body).code).toBe('INSUFFICIENT_CREDITS');
        expect(db.ledger).toHaveLength(0);
    });

    it('lets a tiny balance run a small call (floor is MIN_CALL, not the ceiling) but refuses below the floor', async () => {
        db.account(COMPANY);
        const g = db.grant(COMPANY, 'topup_pack', 150);
        const ok = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(ok.ok).toBe(true);
        if (ok.ok) await settleCredits(ok.reservation, { microcredits: 120 });
        expect(g.remaining_microcredits).toBe(30);
        const refused = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(refused.ok).toBe(false);
        if (!refused.ok) expect(refused.body.billing?.availableMicrocredits).toBe(30);
    });

    it('counts open reservations against the balance so concurrent calls cannot both spend the last credits', async () => {
        db.account(COMPANY);
        db.grant(COMPANY, 'plan_monthly', 150);
        const first = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(first.ok).toBe(true);
        const second = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(second.ok).toBe(false);
        if (first.ok) await releaseReservation(first.reservation);
        const third = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(third.ok).toBe(true);
    });

    it('names an expired trial or a dead subscription instead of INSUFFICIENT_CREDITS', async () => {
        db.account(COMPANY, { subscription_status: 'trial_expired', trial_ends_at: '2026-12-01T00:00:00.000Z' });
        db.grant(COMPANY, 'topup_pack', 5_000);
        const expired = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(expired.ok).toBe(false);
        if (!expired.ok) expect(expired.body).toMatchObject({ code: 'TRIAL_EXPIRED', billing: { subscriptionStatus: 'trial_expired', trialEndsAt: '2026-12-01T00:00:00.000Z' } });
        db.account(COMPANY, { subscription_status: 'canceled' });
        const canceled = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(canceled.ok).toBe(false);
        if (!canceled.ok) expect(canceled.body.code).toBe('SUBSCRIPTION_INACTIVE');
    });

    it('settles in finally when the work throws, charging what was metered before the failure', async () => {
        db.account(COMPANY);
        const g = db.grant(COMPANY, 'plan_monthly', 1_000_000);
        await expect(withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'report_generate' }, async (meter) => {
            meter.usage('claude-haiku-4-5-20251001', { inputTokens: 10_000, outputTokens: 1_000 });
            throw new Error('model exploded');
        })).rejects.toThrow('model exploded');
        // Haiku: (10k × $1 + 1k × $5) / 1M = $0.015 → × 3 × 100k = 4,500 microcredits
        expect(g.remaining_microcredits).toBe(1_000_000 - 4_500);
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle).toMatchObject({ model: 'claude-haiku-4-5-20251001', input_tokens: 10_000, output_tokens: 1_000 });
        expect(settle.metadata.chargedMicrocredits).toBe(4_500);
    });

    it('records a shortfall rather than failing when the balance ran out mid-call', async () => {
        db.account(COMPANY);
        const g = db.grant(COMPANY, 'trial', 200);
        await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async (meter) => { meter.addMicrocredits(5_000); });
        expect(g.remaining_microcredits).toBe(0);
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle.metadata).toMatchObject({ chargedMicrocredits: 5_000, shortfallMicrocredits: 4_800 });
    });

    it('settling the same reservation twice burns grants once', async () => {
        db.account(COMPANY);
        const g = db.grant(COMPANY, 'plan_monthly', 10_000);
        const r = await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        if (!r.ok) throw new Error('unexpected refusal');
        const a = await settleCredits(r.reservation, { microcredits: 1_000 });
        const b = await settleCredits(r.reservation, { microcredits: 1_000 });
        expect(a.chargedMicrocredits).toBe(1_000);
        expect(b.chargedMicrocredits).toBe(0);
        expect(g.remaining_microcredits).toBe(9_000);
        expect(db.ledger.filter(l => l.entry_type === 'settle')).toHaveLength(1);
    });
});

describe('when the database cannot meter', () => {
    it('degrades to an unpersisted shadow reservation when the billing tables are missing, warning once', async () => {
        process.env.BILLING_SHADOW_MODE = 'false';
        db.failWith = missingTable();
        const out = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async (meter) => {
            meter.usage('claude-sonnet-5-5', { inputTokens: 10, outputTokens: 10 });
            return 'still works';
        });
        expect(out).toBe('still works');
        await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async () => 'again');
        const warnings = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(c => String(c[0]).includes('billing tables missing'));
        expect(warnings).toHaveLength(1);
        expect(captureError).not.toHaveBeenCalled();
    });

    it('fails open on other errors, reporting them to Sentry', async () => {
        process.env.BILLING_SHADOW_MODE = 'false';
        db.connectError = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
        const out = await withAiCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' }, async () => 'ok');
        expect(out).toBe('ok');
        expect(captureError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ stage: 'reserve' }));
    });
});

describe('grantCredits', () => {
    it('is idempotent on idempotency_key and writes one grant ledger row', async () => {
        db.account(COMPANY);
        const input = { companyId: COMPANY, sourceType: 'trial' as const, microcredits: 500_000, idempotencyKey: `trial:${COMPANY}`, expiresAt: hoursFromNow(24 * 14) };
        const first = await grantCredits(input);
        const second = await grantCredits(input);
        expect(first.granted).toBe(true);
        expect(first.grantId).toBeTruthy();
        expect(second).toEqual({ granted: false, grantId: null });
        expect(db.grants).toHaveLength(1);
        expect(db.ledger.filter(l => l.entry_type === 'grant')).toHaveLength(1);
        expect(db.ledger[0]).toMatchObject({ delta_microcredits: 500_000, balance_after_microcredits: 500_000, request_id: first.grantId, shadow: false });
        expect(db.accounts.get(COMPANY)!.cached_microcredit_balance).toBe(500_000);
        expect(db.lastTransaction().some(s => s.includes('ON CONFLICT (idempotency_key) DO NOTHING'))).toBe(true);
    });

    it('rejects a non-positive amount and fails loudly when the tables are missing', async () => {
        await expect(grantCredits({ companyId: COMPANY, sourceType: 'trial', microcredits: 0, idempotencyKey: 'x', expiresAt: null })).rejects.toThrow(/positive/);
        db.failWith = missingTable();
        await expect(grantCredits({ companyId: COMPANY, sourceType: 'trial', microcredits: 10, idempotencyKey: 'x', expiresAt: null })).rejects.toMatchObject({ code: '42P01' });
    });
});

describe('maintenance', () => {
    it('reapStaleReservations releases only unsettled reservations older than the cutoff', async () => {
        enforce();
        db.account(COMPANY);
        db.grant(COMPANY, 'plan_monthly', 100_000);
        const old = await reserveCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' });
        const fresh = await reserveCredits({ companyId: COMPANY, userId: USER, workflow: 'ai_chat' });
        if (!old.ok || !fresh.ok) throw new Error('unexpected refusal');
        const oldRow = db.ledger.find(l => l.request_id === old.reservation.requestId)!;
        oldRow.created_at = new Date(Date.now() - 15 * 60_000).toISOString();

        expect(await reapStaleReservations(10)).toBe(1);
        expect(oldRow.settled).toBe(true);
        expect(db.ledger.find(l => l.request_id === fresh.reservation.requestId)!.settled).toBe(false);
        const release = db.ledger.find(l => l.entry_type === 'release')!;
        expect(release).toMatchObject({ request_id: old.reservation.requestId, delta_microcredits: RESERVE_CEILINGS.ai_chat, metadata: { chargedMicrocredits: 0, reaped: true } });
        expect(await reapStaleReservations(10)).toBe(0);
        expect(db.accounts.get(COMPANY)!.cached_microcredit_balance).toBe(100_000);
    });

    it('expireLapsedGrants zeroes lapsed grants, writes expire rows and refreshes the cache', async () => {
        db.account(COMPANY, { cached_microcredit_balance: 900 });
        const lapsed = db.grant(COMPANY, 'trial', 400, { expiresAt: new Date(Date.now() - 60_000).toISOString() });
        const live = db.grant(COMPANY, 'topup_pack', 500);
        expect(await expireLapsedGrants()).toBe(1);
        expect(lapsed.remaining_microcredits).toBe(0);
        expect(live.remaining_microcredits).toBe(500);
        expect(db.ledger.find(l => l.entry_type === 'expire')).toMatchObject({ delta_microcredits: -400, balance_after_microcredits: 500, metadata: { grantId: lapsed.id, sourceType: 'trial' } });
        expect(db.accounts.get(COMPANY)!.cached_microcredit_balance).toBe(500);
        expect(await expireLapsedGrants()).toBe(0);
        db.failWith = missingTable();
        expect(await expireLapsedGrants()).toBe(0);
    });

    it('reconcileCachedBalances rewrites drifted caches from live grants', async () => {
        db.account(COMPANY, { cached_microcredit_balance: 999 });
        db.account('other', { cached_microcredit_balance: 0 });
        db.grant(COMPANY, 'plan_monthly', 5_000);
        expect(await reconcileCachedBalances()).toBe(1);
        expect(db.accounts.get(COMPANY)!.cached_microcredit_balance).toBe(5_000);
        expect(await reconcileCachedBalances()).toBe(0);
    });
});

describe('reads', () => {
    it('getCreditBalance breaks the balance down by source and subtracts open reservations', async () => {
        enforce();
        db.account(COMPANY, { included_monthly_microcredits: 1_000_000, current_period_end: '2027-01-01T00:00:00.000Z' });
        db.grant(COMPANY, 'trial', 100_000, { expiresAt: hoursFromNow(24) });
        db.grant(COMPANY, 'plan_monthly', 50_000, { expiresAt: hoursFromNow(48) });
        db.grant(COMPANY, 'topup_pack', 20_000);
        db.grant(COMPANY, 'auto_reload', 5_000);
        db.grant(COMPANY, 'plan_monthly', 999, { expiresAt: new Date(Date.now() - 1000).toISOString() });
        await reserveCredits({ companyId: COMPANY, userId: null, workflow: 'ai_chat' });
        expect(await getCreditBalance(COMPANY)).toEqual({
            availableMicrocredits: 175_000 - RESERVE_CEILINGS.ai_chat,
            reservedMicrocredits: RESERVE_CEILINGS.ai_chat,
            trialRemainingMicrocredits: 100_000,
            includedRemainingMicrocredits: 50_000,
            purchasedRemainingMicrocredits: 25_000,
            includedMonthlyMicrocredits: 1_000_000,
            lowCredit: true,
            nextResetAt: '2027-01-01T00:00:00.000Z',
        });
        db.failWith = missingTable();
        expect((await getCreditBalance(COMPANY)).availableMicrocredits).toBe(0);
    });

    it('getCreditBalance falls back to the live monthly grant expiry for nextResetAt when the account has no period end (enterprise)', async () => {
        db.account(COMPANY, { billing_mode: 'grandfathered', included_monthly_microcredits: 5_000_000, current_period_end: null });
        const monthEnd = hoursFromNow(24 * 12);
        db.grant(COMPANY, 'plan_monthly', 5_000_000, { expiresAt: monthEnd });
        const balance = await getCreditBalance(COMPANY);
        expect(balance).toMatchObject({ includedRemainingMicrocredits: 5_000_000, includedMonthlyMicrocredits: 5_000_000, nextResetAt: monthEnd, lowCredit: false });
        db.account('no-grant', { current_period_end: null });
        expect((await getCreditBalance('no-grant')).nextResetAt).toBeNull();
    });

    it('getUsageBreakdown aggregates settled calls by workflow, user and day with a recent ledger', async () => {
        db.account(COMPANY);
        db.now = () => new Date('2026-12-20T10:00:00.000Z');
        await withAiCredits({ companyId: COMPANY, userId: 'u1', workflow: 'ai_chat' }, async (m) => m.addMicrocredits(1_000));
        await withAiCredits({ companyId: COMPANY, userId: 'u2', workflow: 'ai_chat' }, async (m) => m.addMicrocredits(2_000));
        db.now = () => new Date('2026-12-21T10:00:00.000Z');
        await withAiCredits({ companyId: COMPANY, userId: 'u1', workflow: 'invoice_parse' }, async (m) => m.addMicrocredits(4_000));
        const out = await getUsageBreakdown(COMPANY, '2026-12-20T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
        expect(out.totalMicrocredits).toBe(7_000);
        expect(out.byWorkflow).toEqual(expect.arrayContaining([
            { workflow: 'ai_chat', microcredits: 3_000, calls: 2 },
            { workflow: 'invoice_parse', microcredits: 4_000, calls: 1 },
        ]));
        expect(out.byUser).toEqual(expect.arrayContaining([
            { userId: 'u1', userName: 'User u1', microcredits: 5_000, calls: 2 },
            { userId: 'u2', userName: 'User u2', microcredits: 2_000, calls: 1 },
        ]));
        expect(out.byDay).toEqual([{ date: '2026-12-20', microcredits: 3_000 }, { date: '2026-12-21', microcredits: 4_000 }]);
        expect(out.ledger).toHaveLength(6);
        expect(out.ledger[0]).toMatchObject({ entryType: 'settle', workflow: 'invoice_parse', userName: 'User u1' });
    });
});
