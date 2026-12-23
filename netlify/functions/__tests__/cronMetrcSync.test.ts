/**
 * cron-metrc-sync: queues one run per company with a Metrc connection and
 * kicks the background function for each, skipping companies whose sync
 * nobody pays for. Store, pool, billing and kick are mocked.
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/cronMetrcSync.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConnectionRow } from '../utils/metrcConnectionStore';

const connections = { activeConnectionCompanyIds: vi.fn(async (): Promise<string[]> => []), findConnection: vi.fn() };
vi.mock('../utils/metrcConnectionStore', () => ({
    activeConnectionCompanyIds: () => connections.activeConnectionCompanyIds(),
    findConnection: (...a: unknown[]) => connections.findConnection(...a),
}));

const billing = { findBillingAccount: vi.fn(), userHasMetrcSeat: vi.fn(async () => false) };
vi.mock('../utils/billingStore', () => ({
    findBillingAccount: (...a: unknown[]) => billing.findBillingAccount(...a),
    userHasMetrcSeat: (...a: unknown[]) => billing.userHasMetrcSeat(...a),
}));

const client = { release: vi.fn() };
vi.mock('../utils/db', () => ({ pool: { connect: async () => client }, sql: vi.fn() }));

const store = {
    failStaleRuns: vi.fn(async () => {}),
    hasActiveRun: vi.fn(async () => false),
    enqueueRun: vi.fn(async (companyId: string) => `run-${companyId.slice(-1)}`),
    finishRun: vi.fn(async () => {}),
};
vi.mock('../utils/metrcSyncStore', () => ({ MetrcSyncStore: class { constructor() { return store; } } }));

const kick = vi.fn(async (): Promise<{ ok: true } | { ok: false; error: string }> => ({ ok: true }));
vi.mock('../utils/metrcSyncRunner', () => ({ kickBackgroundSync: (...a: unknown[]) => kick(...(a as [])) }));

import { handler } from '../cron-metrc-sync';
import { encryptSecret } from '../utils/metrcConnections';

process.env.METRC_CONNECTION_KEY = 'unit-test-connection-key-0123456789';

const A = 'c0ffee00-0000-0000-0000-00000000000a';
const B = 'c0ffee00-0000-0000-0000-00000000000b';
const ENV = 'c0ffee00-0000-0000-0000-00000000000e';

/** A company connection; `registered` says whether NeuroCann's T3+ org minted the key (a seat we pay for). */
const row = (companyId: string, registered: boolean): ConnectionRow => ({
    id: `conn-${companyId.slice(-1)}`, company_id: companyId, scope: 'company', user_id: null,
    api_key_encrypted: encryptSecret(`key-${companyId.slice(-1)}-0123456789abcdef`), api_key_hint: 'cdef', mode: 'read-only', status: 'active',
    metrc_username: null, metrc_hostname: null, has_t3plus: true, t3plus_tier: null, api_access_level: null, licenses: [], sync_licenses: null,
    t3_seat_registered: registered, last_verified_at: null, last_synced_at: null, last_error: null, last_error_at: null,
    created_by: null, created_by_name: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
});
const selfServe = (companyId: string, seats: number) => ({ company_id: companyId, billing_mode: 'self_serve', subscription_status: 'active', paid_metrc_seats: seats, trial_ends_at: null, grace_period_ends_at: null });

const run = () => handler({} as Parameters<typeof handler>[0], {} as Parameters<typeof handler>[1]) as Promise<{ statusCode: number; body: string }>;

beforeEach(() => {
    delete process.env.T3_API_KEY;
    delete process.env.MANIFEST_COMPANY_IDS;
    delete process.env.BILLING_SHADOW_MODE;
    connections.activeConnectionCompanyIds.mockReset().mockResolvedValue([]);
    // A and B each have a company connection on a NeuroCann-registered key; nobody has a billing row.
    connections.findConnection.mockReset().mockImplementation(async (companyId: string) => (companyId === A || companyId === B ? row(companyId, true) : null));
    billing.findBillingAccount.mockReset().mockResolvedValue(null);
    for (const fn of Object.values(store)) fn.mockClear();
    store.hasActiveRun.mockResolvedValue(false);
    kick.mockClear().mockResolvedValue({ ok: true });
    client.release.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('cron-metrc-sync', () => {
    it('is a no-op with no connections and no deploy key', async () => {
        const res = await run();
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toEqual({ skipped: true, reason: 'NO_CONNECTIONS' });
        expect(store.enqueueRun).not.toHaveBeenCalled();
    });

    it('queues and kicks a run for every active connection and the env company', async () => {
        connections.activeConnectionCompanyIds.mockResolvedValue([A, B]);
        process.env.T3_API_KEY = 'deploy-key';
        process.env.MANIFEST_COMPANY_IDS = ENV;
        const res = await run();
        expect(res.statusCode).toBe(200);
        expect(store.enqueueRun.mock.calls.map(c => c[0])).toEqual([A, B, ENV]);
        expect(kick).toHaveBeenCalledTimes(3);
        expect(JSON.parse(res.body).results).toEqual([
            { companyId: A, runId: 'run-a' }, { companyId: B, runId: 'run-b' }, { companyId: ENV, runId: 'run-e' },
        ]);
        expect(client.release).toHaveBeenCalledTimes(1);
    });

    it('skips a company whose run is still active and carries on with the rest', async () => {
        connections.activeConnectionCompanyIds.mockResolvedValue([A, B]);
        store.hasActiveRun.mockImplementation(async (c: string) => c === A);
        const res = await run();
        expect(store.enqueueRun.mock.calls.map(c => c[0])).toEqual([B]);
        expect(JSON.parse(res.body).results).toEqual([{ companyId: A, skipped: 'RUN_ACTIVE' }, { companyId: B, runId: 'run-b' }]);
    });

    it('fails the queued row when the background kick does not go through, and reports 502', async () => {
        connections.activeConnectionCompanyIds.mockResolvedValue([A, B]);
        kick.mockImplementation(async () => (kick.mock.calls.length === 1 ? { ok: false, error: 'Background sync responded 500.' } : { ok: true }));
        const res = await run();
        expect(res.statusCode).toBe(502);
        expect(store.finishRun).toHaveBeenCalledWith('run-a', expect.objectContaining({ status: 'failed', error: 'Background sync responded 500.' }));
        expect(JSON.parse(res.body).results[1]).toEqual({ companyId: B, runId: 'run-b' });
    });

    it('skips a connection whose company is listed but has since lost its credentials', async () => {
        connections.activeConnectionCompanyIds.mockResolvedValue([A, B]);
        connections.findConnection.mockImplementation(async (companyId: string) => (companyId === B ? row(B, true) : null));
        const res = await run();
        expect(JSON.parse(res.body).results).toEqual([{ companyId: A, skipped: 'NOT_CONFIGURED' }, { companyId: B, runId: 'run-b' }]);
    });

    it('with billing enforced, skips (does not fail) a self-serve company with no Metrc seat on a NeuroCann-registered key, and still syncs the others', async () => {
        process.env.BILLING_SHADOW_MODE = 'false';
        connections.activeConnectionCompanyIds.mockResolvedValue([A, B]);
        billing.findBillingAccount.mockImplementation(async (companyId: string) => (companyId === A ? selfServe(A, 0) : selfServe(B, 1)));
        const res = await run();
        expect(res.statusCode).toBe(200);
        expect(store.enqueueRun.mock.calls.map(c => c[0])).toEqual([B]);
        expect(JSON.parse(res.body).results).toEqual([{ companyId: A, skipped: 'METRC_SYNC_UNBILLABLE' }, { companyId: B, runId: 'run-b' }]);
        expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(`${A} skipped — METRC_SYNC_UNBILLABLE`));
        expect(store.failStaleRuns).not.toHaveBeenCalledWith(A);
    });

    it('a BYO key, a grandfathered account, or shadow mode keeps an unseated company syncing', async () => {
        connections.activeConnectionCompanyIds.mockResolvedValue([A, B]);
        billing.findBillingAccount.mockImplementation(async (companyId: string) => (companyId === A ? selfServe(A, 0) : { ...selfServe(B, 0), billing_mode: 'grandfathered' }));
        // Shadow mode (default): both run.
        expect(JSON.parse((await run()).body).results.map((r: { runId?: string }) => r.runId)).toEqual(['run-a', 'run-b']);

        // Enforced: A pasted its own key, B is grandfathered — both still run.
        process.env.BILLING_SHADOW_MODE = 'false';
        connections.findConnection.mockImplementation(async (companyId: string) => (companyId === A ? row(A, false) : row(B, true)));
        store.enqueueRun.mockClear();
        expect(JSON.parse((await run()).body).results.map((r: { runId?: string }) => r.runId)).toEqual(['run-a', 'run-b']);
    });
});
