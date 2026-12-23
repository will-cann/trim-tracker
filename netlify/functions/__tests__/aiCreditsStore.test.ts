/**
 * aiCreditsStore: the SQL shapes the engine relies on (row locks, FIFO
 * order, idempotent inserts) and the pre-migration 42P01 fallbacks.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/aiCreditsStore.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FakeDb, missingTable } from './aiCreditsFakeDb';

const state = vi.hoisted(() => ({ db: null as unknown as { sql: (...a: any[]) => any } }));
vi.mock('../utils/db', () => ({ sql: (...a: unknown[]) => state.db.sql(...a), pool: {} }));

import {
    consumeGrants,
    expireGrants,
    findAccount,
    insertGrant,
    insertLedger,
    liveGrants,
    liveGrantsNoLock,
    lockAccount,
    lockOpenReservation,
    openReservations,
    openReservedTotalNoLock,
    reconcileCachedBalancesSql,
    usageByWorkflow,
} from '../utils/aiCreditsStore';

const COMPANY = 'c1';
let db: FakeDb;
const recorded = (fn: string) => db.statements.find(s => s.includes(fn)) ?? '';

beforeEach(() => {
    db = new FakeDb();
    state.db = db;
});

describe('locking and ordering', () => {
    it('lockAccount selects the billing row FOR UPDATE', async () => {
        db.account(COMPANY, { billing_mode: 'self_serve', subscription_status: 'trialing', cached_microcredit_balance: 42 });
        const row = await lockAccount(db, COMPANY);
        expect(row).toMatchObject({ company_id: COMPANY, subscription_status: 'trialing', cached_microcredit_balance: 42 });
        expect(recorded('FROM billing_accounts')).toMatch(/WHERE company_id = \$1 FOR UPDATE$/);
        expect(await lockAccount(db, 'nobody')).toBeNull();
    });

    it('liveGrants orders by expires_at ASC NULLS LAST, created_at ASC and locks when asked', async () => {
        const never = db.grant(COMPANY, 'topup_pack', 10, { expiresAt: null, createdAt: '2026-01-01T00:00:00.000Z' });
        const later = db.grant(COMPANY, 'plan_monthly', 10, { expiresAt: '2027-06-01T00:00:00.000Z', createdAt: '2026-01-02T00:00:00.000Z' });
        const soon = db.grant(COMPANY, 'trial', 10, { expiresAt: '2027-01-01T00:00:00.000Z', createdAt: '2026-01-03T00:00:00.000Z' });
        db.grant(COMPANY, 'trial', 0, { expiresAt: '2027-01-01T00:00:00.000Z' });
        db.grant(COMPANY, 'trial', 10, { expiresAt: '2020-01-01T00:00:00.000Z' });
        db.grant('other', 'trial', 10);
        const rows = await liveGrants(db, COMPANY, { forUpdate: true, asOf: new Date('2026-12-22T00:00:00.000Z') });
        expect(rows.map(r => r.id)).toEqual([soon.id, later.id, never.id]);
        const stmt = recorded('FROM ai_credit_grants');
        expect(stmt).toContain('ORDER BY expires_at ASC NULLS LAST, created_at ASC FOR UPDATE');
        await liveGrants(db, COMPANY);
        expect(db.statements.at(-1)).not.toContain('FOR UPDATE');
    });

    it('lockOpenReservation locks only the unsettled reserve row', async () => {
        await insertLedger(db, { companyId: COMPANY, userId: null, requestId: 'r1', entryType: 'reserve', workflow: 'ai_chat', deltaMicrocredits: -100, balanceAfterMicrocredits: 0, shadow: false });
        expect(await lockOpenReservation(db, 'r1')).toMatchObject({ request_id: 'r1', entry_type: 'reserve' });
        expect(recorded("entry_type = 'reserve' AND settled = false FOR UPDATE")).toBeTruthy();
        db.ledger[0].settled = true;
        expect(await lockOpenReservation(db, 'r1')).toBeNull();
    });
});

describe('idempotent inserts', () => {
    it('insertLedger is a no-op on a repeated (request_id, entry_type)', async () => {
        const base = { companyId: COMPANY, userId: 'u1', requestId: 'r1', workflow: 'ai_chat' as const, deltaMicrocredits: -100, balanceAfterMicrocredits: 900, shadow: true };
        expect(await insertLedger(db, { ...base, entryType: 'reserve' })).toMatchObject({ request_id: 'r1', shadow: true, settled: false });
        expect(await insertLedger(db, { ...base, entryType: 'reserve' })).toBeNull();
        expect(await insertLedger(db, { ...base, entryType: 'settle', settled: true })).toMatchObject({ entry_type: 'settle' });
        expect(recorded('INSERT INTO ai_credit_ledger')).toContain('ON CONFLICT (request_id, entry_type) DO NOTHING');
        expect(db.ledger).toHaveLength(2);
    });

    it('insertGrant is a no-op on a repeated idempotency_key and seeds remaining = initial', async () => {
        const input = { companyId: COMPANY, sourceType: 'plan_monthly' as const, idempotencyKey: 'inv:in_1', microcredits: 1_000_000, expiresAt: '2027-01-01T00:00:00.000Z' };
        const g = await insertGrant(db, input);
        expect(g).toMatchObject({ initial_microcredits: 1_000_000, remaining_microcredits: 1_000_000, idempotency_key: 'inv:in_1' });
        expect(await insertGrant(db, input)).toBeNull();
        expect(recorded('INSERT INTO ai_credit_grants')).toContain('ON CONFLICT (idempotency_key) DO NOTHING');
    });
});

describe('consumeGrants', () => {
    it('decrements FIFO and reports a shortfall when the balance runs out', async () => {
        const a = db.grant(COMPANY, 'trial', 300, { expiresAt: '2027-01-01T00:00:00.000Z' });
        const b = db.grant(COMPANY, 'topup_pack', 500);
        const out = await consumeGrants(db, COMPANY, 1_000, new Date('2026-12-22T00:00:00.000Z'));
        expect(out.consumed).toEqual([
            { grantId: a.id, sourceType: 'trial', consumed: 300, remainingAfter: 0 },
            { grantId: b.id, sourceType: 'topup_pack', consumed: 500, remainingAfter: 0 },
        ]);
        expect(out).toMatchObject({ total: 800, shortfall: 200 });
        expect(await consumeGrants(db, COMPANY, 0)).toEqual({ consumed: [], total: 0, shortfall: 0 });
    });
});

describe('expireGrants', () => {
    it('zeroes only lapsed grants with credit left and returns what they lost', async () => {
        const lapsed = db.grant(COMPANY, 'trial', 250, { expiresAt: '2026-12-01T00:00:00.000Z' });
        db.grant(COMPANY, 'trial', 0, { expiresAt: '2026-12-01T00:00:00.000Z' });
        const live = db.grant(COMPANY, 'plan_monthly', 100, { expiresAt: '2027-12-01T00:00:00.000Z' });
        const out = await expireGrants(db, new Date('2026-12-22T00:00:00.000Z'));
        expect(out).toEqual([{ grantId: lapsed.id, companyId: COMPANY, sourceType: 'trial', expiredMicrocredits: 250 }]);
        expect(lapsed.remaining_microcredits).toBe(0);
        expect(live.remaining_microcredits).toBe(100);
    });
});

describe('before migrations 072/073 (42P01)', () => {
    beforeEach(() => { db.failWith = missingTable(); });

    it('reads degrade to empty', async () => {
        expect(await lockAccount(db, COMPANY)).toBeNull();
        expect(await findAccount(COMPANY)).toBeNull();
        expect(await liveGrantsNoLock(COMPANY)).toEqual([]);
        expect(await openReservedTotalNoLock(COMPANY)).toBe(0);
        expect(await openReservations(10)).toEqual([]);
        expect(await usageByWorkflow(COMPANY, '2026-01-01', '2026-02-01')).toEqual([]);
        expect(await reconcileCachedBalancesSql()).toBe(0);
    });

    it('writes still fail loudly', async () => {
        await expect(insertLedger(db, { companyId: COMPANY, userId: null, requestId: 'r', entryType: 'reserve', workflow: null, deltaMicrocredits: 0, balanceAfterMicrocredits: 0, shadow: true })).rejects.toMatchObject({ code: '42P01' });
        await expect(insertGrant(db, { companyId: COMPANY, sourceType: 'trial', idempotencyKey: 'k', microcredits: 1, expiresAt: null })).rejects.toMatchObject({ code: '42P01' });
    });

    it('other errors propagate from reads', async () => {
        db.failWith = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
        await expect(findAccount(COMPANY)).rejects.toThrow('connection refused');
        await expect(lockAccount(db, COMPANY)).rejects.toThrow('connection refused');
    });
});
