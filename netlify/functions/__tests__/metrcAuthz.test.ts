/**
 * metrcAuthz: who may write to Metrc through NeuroCann, and whether a
 * company's background sync is paid for. Both stores and the T3 client are
 * mocked; every gate branch is exercised with billing enforced, then the
 * bypasses (grandfathered, no billing row, shadow mode).
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/metrcAuthz.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConnectionRow } from '../utils/metrcConnectionStore';
import type { BillingAccountRow } from '../utils/billingStore';
import type { AuthenticatedContext } from '../utils/auth';

const store = { findConnection: vi.fn(), activeConnectionCompanyIds: vi.fn(async () => []) };
vi.mock('../utils/metrcConnectionStore', () => ({
    findConnection: (...a: unknown[]) => store.findConnection(...a),
    activeConnectionCompanyIds: () => store.activeConnectionCompanyIds(),
}));

const billing = { findBillingAccount: vi.fn(), userHasMetrcSeat: vi.fn() };
vi.mock('../utils/billingStore', () => ({
    findBillingAccount: (...a: unknown[]) => billing.findBillingAccount(...a),
    userHasMetrcSeat: (...a: unknown[]) => billing.userHasMetrcSeat(...a),
}));

const t3 = { permissions: vi.fn() };
vi.mock('../utils/t3', async () => {
    const actual = await vi.importActual<typeof import('../utils/t3')>('../utils/t3');
    return { ...actual, t3PackagePermissions: (...a: unknown[]) => t3.permissions(...a) };
});

import {
    authorizeMetrcMutation, billingShadowMode, canRegisterMetrcLogin, enforcementFor, isMetrcSyncBillable, roleMayMutate, seatGate, workspaceGate,
} from '../utils/metrcAuthz';
import { encryptSecret, type MetrcCredentials } from '../utils/metrcConnections';

process.env.METRC_CONNECTION_KEY = 'unit-test-connection-key-0123456789';

const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
const LICENSE = 'CUL000030';

const director: AuthenticatedContext = { userId: 'u-dir', companyId: COMPANY, role: 'director', departments: [] };
const complianceManager: AuthenticatedContext = { userId: 'u-cm', companyId: COMPANY, role: 'department_manager', departments: ['compliance'] };
const trimManager: AuthenticatedContext = { userId: 'u-tm', companyId: COMPANY, role: 'department_manager', departments: ['trim'] };
const technician: AuthenticatedContext = { userId: 'u-tech', companyId: COMPANY, role: 'technician', departments: ['compliance'] };

const account = (over: Partial<BillingAccountRow> = {}): BillingAccountRow => ({
    company_id: COMPANY, billing_mode: 'self_serve', payment_provider: 'stripe', provider_customer_id: 'cus_1', provider_subscription_id: 'sub_1',
    provider_payment_method_token: null, payment_method_summary: null, provider_metadata: {}, plan_code: 'workspace_monthly', subscription_status: 'active',
    base_price_cents: 5000, metrc_seat_price_cents: 2000, paid_metrc_seats: 1, account_credit_cents: 0, included_monthly_microcredits: 1_000_000,
    cached_microcredit_balance: 0, trial_ends_at: null, current_period_start: null, current_period_end: null, grace_period_ends_at: null,
    cancel_at_period_end: false, auto_reload_enabled: false, auto_reload_threshold_microcredits: null, auto_reload_pack_code: null,
    auto_reload_monthly_cap_cents: null, auto_reload_spent_period_cents: 0, last_auto_reload_at: null, billing_email: null,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...over,
});

const row = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
    id: 'conn-1', company_id: COMPANY, scope: 'company', user_id: null,
    api_key_encrypted: encryptSecret('company-key-0123456789abcdef'), api_key_hint: 'cdef', mode: 'live', status: 'active',
    metrc_username: 'ops@proper.com', metrc_hostname: 'mo.metrc.com', has_t3plus: true, t3plus_tier: 'Team', api_access_level: 'full',
    licenses: [], sync_licenses: null, t3_seat_registered: true, last_verified_at: null, last_synced_at: null, last_error: null, last_error_at: null,
    created_by: null, created_by_name: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...over,
});
const personalRow = (userId: string, over: Partial<ConnectionRow> = {}) =>
    row({ id: `conn-${userId}`, scope: 'user', user_id: userId, api_key_encrypted: encryptSecret(`personal-key-${userId}-0123456789`), api_key_hint: '6789', ...over });

/** Store behaviour: a company row, plus personal rows for the given users. */
function connections(opts: { company?: ConnectionRow | null; personal?: Record<string, ConnectionRow> }) {
    store.findConnection.mockImplementation(async (_c: string, sel?: { scope?: string; userId?: string }) => {
        if (sel?.scope === 'user') return opts.personal?.[sel.userId!] ?? null;
        return opts.company === undefined ? row() : opts.company;
    });
}

const enforce = () => { process.env.BILLING_SHADOW_MODE = 'false'; };

beforeEach(() => {
    process.env.METRC_CONNECTION_KEY = 'unit-test-connection-key-0123456789';
    delete process.env.BILLING_SHADOW_MODE;
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.DEV_ENFORCE_BILLING;
    delete process.env.T3_API_KEY;
    delete process.env.MANIFEST_COMPANY_IDS;
    store.findConnection.mockReset();
    connections({});
    billing.findBillingAccount.mockReset().mockResolvedValue(account());
    billing.userHasMetrcSeat.mockReset().mockResolvedValue(true);
    t3.permissions.mockReset().mockResolvedValue(['packages/active:new_transfer']);
    vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('billingShadowMode', () => {
    it('is on unless BILLING_SHADOW_MODE=false, and dev bypass needs an explicit opt-in', () => {
        expect(billingShadowMode()).toBe(true);
        process.env.BILLING_SHADOW_MODE = 'true';
        expect(billingShadowMode()).toBe(true);
        process.env.BILLING_SHADOW_MODE = 'false';
        expect(billingShadowMode()).toBe(false);
        process.env.DEV_BYPASS_AUTH = 'true';
        expect(billingShadowMode()).toBe(true);
        process.env.DEV_ENFORCE_BILLING = 'true';
        expect(billingShadowMode()).toBe(false);
    });
});

describe('roleMayMutate', () => {
    it('admits directors, admins and compliance / post-harvest managers only', () => {
        expect(roleMayMutate(director)).toBe(true);
        expect(roleMayMutate({ role: 'admin', departments: [] })).toBe(true);
        expect(roleMayMutate(complianceManager)).toBe(true);
        expect(roleMayMutate({ role: 'department_manager', departments: ['post_harvest'] })).toBe(true);
        expect(roleMayMutate(trimManager)).toBe(false);
        expect(roleMayMutate(technician)).toBe(false);
    });
});

describe('workspaceGate / enforcementFor', () => {
    it('passes trialing, active and past_due inside grace when enforcing', async () => {
        enforce();
        for (const subscription_status of ['trialing', 'active'] as const) {
            billing.findBillingAccount.mockResolvedValue(account({ subscription_status }));
            expect((await workspaceGate(COMPANY)).ok).toBe(true);
        }
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'past_due', grace_period_ends_at: new Date(Date.now() + 86_400_000).toISOString() }));
        expect((await workspaceGate(COMPANY)).ok).toBe(true);
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'past_due', grace_period_ends_at: new Date(Date.now() - 1000).toISOString() }));
        expect(await workspaceGate(COMPANY)).toMatchObject({ ok: false, statusCode: 402, code: 'SUBSCRIPTION_INACTIVE' });
    });

    it('refuses expired trials and dead subscriptions with a BillingErrorBody', async () => {
        enforce();
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'trial_expired', trial_ends_at: '2026-12-10T00:00:00Z' }));
        const gate = await workspaceGate(COMPANY);
        expect(gate).toMatchObject({ ok: false, statusCode: 402, code: 'TRIAL_EXPIRED' });
        if (!gate.ok) expect(gate.body).toEqual({ error: expect.stringContaining('trial'), code: 'TRIAL_EXPIRED', billing: { subscriptionStatus: 'trial_expired', trialEndsAt: '2026-12-10T00:00:00Z' }, upgradePath: '/settings?section=billing' });
        for (const subscription_status of ['canceled', 'unpaid'] as const) {
            billing.findBillingAccount.mockResolvedValue(account({ subscription_status }));
            expect(await workspaceGate(COMPANY)).toMatchObject({ ok: false, code: 'SUBSCRIPTION_INACTIVE' });
        }
        expect(enforcementFor(account({ subscription_status: 'canceled' }))).toEqual({ shadowMode: false, writesAllowed: false, aiAllowed: false, metrcMutationsAllowed: false });
    });

    it('never refuses in shadow mode, for non-self-serve accounts, or without a billing row', async () => {
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'canceled' }));
        expect(await workspaceGate(COMPANY)).toMatchObject({ ok: true, enforcement: { shadowMode: true, writesAllowed: true } });
        enforce();
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'canceled', billing_mode: 'grandfathered' }));
        expect((await workspaceGate(COMPANY)).ok).toBe(true);
        billing.findBillingAccount.mockResolvedValue(null);
        expect(await workspaceGate(COMPANY)).toMatchObject({ ok: true, account: null, enforcement: { shadowMode: false, writesAllowed: true, metrcMutationsAllowed: true } });
    });
});

describe('authorizeMetrcMutation (enforcing)', () => {
    beforeEach(enforce);

    it('lets a paid writer with a personal live connection through, under their own key, after checking T3', async () => {
        connections({ personal: { 'u-cm': personalRow('u-cm') } });
        const gate = await authorizeMetrcMutation(complianceManager, 'new_transfer', LICENSE);
        expect(gate.ok).toBe(true);
        if (gate.ok) {
            expect(gate.creds).toMatchObject({ source: 'connection', apiKey: 'personal-key-u-cm-0123456789', mode: 'live' });
            expect(gate.creds.source === 'connection' && gate.creds.connection.scope).toBe('user');
            expect(gate.writer).toEqual({ userId: 'u-cm' });
            expect(gate.enforcement.shadowMode).toBe(false);
        }
        expect(t3.permissions).toHaveBeenCalledWith(LICENSE);
        expect(billing.userHasMetrcSeat).toHaveBeenCalledWith(COMPANY, 'u-cm');
    });

    it('inactive workspace → 402 SUBSCRIPTION_INACTIVE before anything else is looked at', async () => {
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'unpaid' }));
        const gate = await authorizeMetrcMutation(director, 'new_transfer', LICENSE);
        expect(gate).toMatchObject({ ok: false, statusCode: 402, code: 'SUBSCRIPTION_INACTIVE', body: { code: 'SUBSCRIPTION_INACTIVE', upgradePath: '/settings?section=billing' } });
        expect(billing.userHasMetrcSeat).not.toHaveBeenCalled();
        expect(store.findConnection).not.toHaveBeenCalled();
    });

    it('wrong role or department → 403 ROLE, before the seat is checked', async () => {
        expect(await authorizeMetrcMutation(technician, 'new_transfer', LICENSE)).toMatchObject({ ok: false, statusCode: 403, code: 'ROLE', error: expect.stringContaining('technician') });
        expect(await authorizeMetrcMutation(trimManager, 'new_transfer', LICENSE)).toMatchObject({ ok: false, statusCode: 403, code: 'ROLE' });
        expect(billing.userHasMetrcSeat).not.toHaveBeenCalled();
    });

    it('no paid seat → 402 METRC_SEAT_REQUIRED, even for a director', async () => {
        billing.userHasMetrcSeat.mockResolvedValue(false);
        connections({ personal: { 'u-dir': personalRow('u-dir') } });
        const gate = await authorizeMetrcMutation(director, 'new_transfer', LICENSE);
        expect(gate).toMatchObject({ ok: false, statusCode: 402, code: 'METRC_SEAT_REQUIRED', body: { code: 'METRC_SEAT_REQUIRED', billing: { subscriptionStatus: 'active' } } });
        expect(t3.permissions).not.toHaveBeenCalled();
    });

    it('seat but no personal connection → 402 METRC_CONNECTION_REQUIRED (the company key is not used for writes)', async () => {
        const gate = await authorizeMetrcMutation(director, 'new_transfer', LICENSE);
        expect(gate).toMatchObject({ ok: false, statusCode: 402, code: 'METRC_CONNECTION_REQUIRED' });
        expect(t3.permissions).not.toHaveBeenCalled();
    });

    it('nothing configured at all → 503 NOT_CONFIGURED', async () => {
        connections({ company: null });
        expect(await authorizeMetrcMutation(director, 'new_transfer', LICENSE)).toMatchObject({ ok: false, statusCode: 503, code: 'NOT_CONFIGURED' });
    });

    it('a read-only personal connection → 403 READ_ONLY', async () => {
        connections({ personal: { 'u-dir': personalRow('u-dir', { mode: 'read-only' }) } });
        expect(await authorizeMetrcMutation(director, 'new_transfer', LICENSE)).toMatchObject({ ok: false, statusCode: 403, code: 'READ_ONLY', error: expect.stringContaining('Your Metrc connection') });
        expect(t3.permissions).not.toHaveBeenCalled();
    });

    it('T3 says the login cannot create transfers on that licence → 403 NO_T3_PERMISSION', async () => {
        connections({ personal: { 'u-dir': personalRow('u-dir') } });
        t3.permissions.mockResolvedValue(['packages/active:view']);
        expect(await authorizeMetrcMutation(director, 'new_transfer', LICENSE)).toMatchObject({ ok: false, statusCode: 403, code: 'NO_T3_PERMISSION', error: expect.stringContaining(LICENSE) });
    });

    it('lets a T3 failure propagate so the handler can map it', async () => {
        connections({ personal: { 'u-dir': personalRow('u-dir') } });
        t3.permissions.mockRejectedValue(new Error('T3 down'));
        await expect(authorizeMetrcMutation(director, 'new_transfer', LICENSE)).rejects.toThrow('T3 down');
    });

    it('only checks T3 permissions for actions it knows the permission name of', async () => {
        connections({ personal: { 'u-dir': personalRow('u-dir') } });
        expect((await authorizeMetrcMutation(director, 'harvest', LICENSE)).ok).toBe(true);
        expect(t3.permissions).not.toHaveBeenCalled();
    });
});

describe('authorizeMetrcMutation (bypasses)', () => {
    it('grandfathered: no seat and no personal connection still passes, on the company key, with a log line', async () => {
        enforce();
        billing.findBillingAccount.mockResolvedValue(account({ billing_mode: 'grandfathered', paid_metrc_seats: 0, subscription_status: 'active' }));
        billing.userHasMetrcSeat.mockResolvedValue(false);
        const gate = await authorizeMetrcMutation(director, 'new_transfer', LICENSE);
        expect(gate.ok).toBe(true);
        if (gate.ok) expect(gate.creds).toMatchObject({ source: 'connection', apiKey: 'company-key-0123456789abcdef' });
        expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/without a paid seat.*grandfathered.*key=company/));
    });

    it('shadow mode: a self-serve director without a seat passes on the company key, but role and T3 still apply', async () => {
        billing.userHasMetrcSeat.mockResolvedValue(false);
        expect((await authorizeMetrcMutation(director, 'new_transfer', LICENSE)).ok).toBe(true);
        expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/shadow/));
        expect(await authorizeMetrcMutation(technician, 'new_transfer', LICENSE)).toMatchObject({ ok: false, code: 'ROLE' });
        t3.permissions.mockResolvedValue([]);
        expect(await authorizeMetrcMutation(director, 'new_transfer', LICENSE)).toMatchObject({ ok: false, code: 'NO_T3_PERMISSION' });
    });

    it('prefers the personal connection even when bypassed, so the write is attributed correctly', async () => {
        billing.findBillingAccount.mockResolvedValue(null);
        connections({ personal: { 'u-dir': personalRow('u-dir') } });
        const gate = await authorizeMetrcMutation(director, 'new_transfer', LICENSE);
        expect(gate.ok && gate.creds.apiKey).toBe('personal-key-u-dir-0123456789');
    });

    it('a read-only company key still refuses writes for a bypassed company', async () => {
        connections({ company: row({ mode: 'read-only' }) });
        billing.userHasMetrcSeat.mockResolvedValue(false);
        expect(await authorizeMetrcMutation(director, 'new_transfer', LICENSE)).toMatchObject({ ok: false, statusCode: 403, code: 'READ_ONLY' });
    });

    it('falls back to the deploy key for the allowlisted grandfathered company', async () => {
        process.env.T3_API_KEY = 'deploy-key';
        process.env.T3_MODE = 'live';
        process.env.MANIFEST_COMPANY_IDS = COMPANY;
        connections({ company: null });
        billing.findBillingAccount.mockResolvedValue(account({ billing_mode: 'grandfathered' }));
        billing.userHasMetrcSeat.mockResolvedValue(false);
        const gate = await authorizeMetrcMutation(director, 'new_transfer', LICENSE);
        expect(gate.ok && gate.creds).toMatchObject({ source: 'env', apiKey: 'deploy-key' });
        delete process.env.T3_MODE;
    });
});

describe('seatGate / canRegisterMetrcLogin', () => {
    it('seatGate reports the seat fact even when billing is bypassed', async () => {
        billing.userHasMetrcSeat.mockResolvedValue(false);
        expect(await seatGate(director)).toMatchObject({ ok: true, seat: false, reason: 'bypass' });
        billing.userHasMetrcSeat.mockResolvedValue(true);
        expect(await seatGate(director)).toMatchObject({ ok: true, seat: true, reason: 'paid_seat' });
        enforce();
        billing.userHasMetrcSeat.mockResolvedValue(false);
        expect(await seatGate(director)).toMatchObject({ ok: false, statusCode: 402, code: 'METRC_SEAT_REQUIRED' });
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'trial_expired' }));
        expect(await seatGate(director)).toMatchObject({ ok: false, code: 'TRIAL_EXPIRED' });
    });

    it('a Metrc login may join our T3+ organisation only once a seat is paid for (or billing is bypassed)', async () => {
        enforce();
        expect(await canRegisterMetrcLogin(COMPANY)).toEqual({ ok: true, reason: 'paid_seat' });
        billing.findBillingAccount.mockResolvedValue(account({ paid_metrc_seats: 0 }));
        expect(await canRegisterMetrcLogin(COMPANY)).toMatchObject({ ok: false, statusCode: 402, code: 'METRC_SEAT_REQUIRED', body: { code: 'METRC_SEAT_REQUIRED' } });
        billing.findBillingAccount.mockResolvedValue(account({ subscription_status: 'trialing', paid_metrc_seats: 1 }));
        expect((await canRegisterMetrcLogin(COMPANY)).ok).toBe(false);
        billing.findBillingAccount.mockResolvedValue(account({ billing_mode: 'enterprise_manual', paid_metrc_seats: 0 }));
        expect(await canRegisterMetrcLogin(COMPANY)).toEqual({ ok: true, reason: 'grandfathered' });
        billing.findBillingAccount.mockResolvedValue(null);
        expect(await canRegisterMetrcLogin(COMPANY)).toEqual({ ok: true, reason: 'grandfathered' });
        delete process.env.BILLING_SHADOW_MODE;
        billing.findBillingAccount.mockResolvedValue(account({ paid_metrc_seats: 0 }));
        expect(await canRegisterMetrcLogin(COMPANY)).toEqual({ ok: true, reason: 'shadow' });
    });
});

describe('isMetrcSyncBillable', () => {
    const registered: MetrcCredentials = { apiKey: 'k', mode: 'read-only', source: 'connection', connection: row({ t3_seat_registered: true }) };
    const byo: MetrcCredentials = { apiKey: 'k', mode: 'read-only', source: 'connection', connection: row({ t3_seat_registered: false }) };
    const env: MetrcCredentials = { apiKey: 'k', mode: 'read-only', source: 'env' };

    it('names why a sync is covered, in order: paid seat, BYO key, deploy key, grandfathered, shadow', async () => {
        enforce();
        expect(await isMetrcSyncBillable(COMPANY, registered)).toEqual({ ok: true, reason: 'paid_seat' });
        billing.findBillingAccount.mockResolvedValue(account({ paid_metrc_seats: 0 }));
        expect(await isMetrcSyncBillable(COMPANY, byo)).toEqual({ ok: true, reason: 'byo_key' });
        expect(await isMetrcSyncBillable(COMPANY, env)).toEqual({ ok: true, reason: 'env_key' });
        billing.findBillingAccount.mockResolvedValue(account({ paid_metrc_seats: 0, billing_mode: 'grandfathered' }));
        expect(await isMetrcSyncBillable(COMPANY, registered)).toEqual({ ok: true, reason: 'grandfathered' });
        billing.findBillingAccount.mockResolvedValue(null);
        expect(await isMetrcSyncBillable(COMPANY, registered)).toEqual({ ok: true, reason: 'grandfathered' });
        delete process.env.BILLING_SHADOW_MODE;
        billing.findBillingAccount.mockResolvedValue(account({ paid_metrc_seats: 0 }));
        expect(await isMetrcSyncBillable(COMPANY, registered)).toEqual({ ok: true, reason: 'shadow' });
    });

    it('refuses a self-serve company on a NeuroCann-registered key with no seat, when enforcing', async () => {
        enforce();
        billing.findBillingAccount.mockResolvedValue(account({ paid_metrc_seats: 0, subscription_status: 'trialing', trial_ends_at: '2027-01-05T00:00:00Z' }));
        const result = await isMetrcSyncBillable(COMPANY, registered);
        expect(result).toMatchObject({ ok: false, code: 'METRC_SYNC_UNBILLABLE', error: expect.stringContaining('Metrc Writer seat') });
        if (!result.ok) expect(result.body).toMatchObject({ code: 'METRC_SYNC_UNBILLABLE', billing: { subscriptionStatus: 'trialing', trialEndsAt: '2027-01-05T00:00:00Z' }, upgradePath: '/settings?section=billing' });
    });
});
