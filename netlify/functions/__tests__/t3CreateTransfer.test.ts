/**
 * t3-create-transfer handler tests. The T3 client is mocked; asserts the
 * endpoint:
 *   - is gated by the manifest access code and by T3_API_KEY
 *   - refuses submit=true in read-only mode but still dry-runs
 *   - resolves ids from T3 and forwards a well-formed payload
 *   - finds the new manifest number after a submit
 *   - maps T3 and validation failures to useful 4xx responses
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { T3Mode } from '../../../shared/manifest/t3';
import type { ConnectionRow } from '../utils/metrcConnectionStore';

const resolveContext = vi.fn();
// No database in unit tests: by default the company has no self-serve connection, so the deploy key + allowlist apply.
const store = { findConnection: vi.fn() };
vi.mock('../utils/metrcConnectionStore', () => ({
    findConnection: (...a: unknown[]) => store.findConnection(...a),
    activeConnectionCompanyIds: async () => [],
}));

// No billing row either: billing is bypassed (grandfathered shape) unless a test says otherwise.
const billing = { findBillingAccount: vi.fn(), userHasMetrcSeat: vi.fn() };
vi.mock('../utils/billingStore', () => ({
    findBillingAccount: (...a: unknown[]) => billing.findBillingAccount(...a),
    userHasMetrcSeat: (...a: unknown[]) => billing.userHasMetrcSeat(...a),
}));

vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: (...a: unknown[]) => resolveContext(...a) };
});

const t3 = {
    inputs: vi.fn(),
    destination: vi.fn(),
    transporter: vi.fn(),
    eligible: vi.fn(),
    create: vi.fn(),
    outgoing: vi.fn(),
    permissions: vi.fn(),
};
let mode: T3Mode = 'read-only';
/** The deploy key's mode comes from T3_MODE; the mocked t3Mode() mirrors it for the handler's own checks. */
const setMode = (m: T3Mode) => { mode = m; process.env.T3_MODE = m; };

/** Every key the handler ran T3 calls under, in order. */
const keysUsed: string[] = [];

vi.mock('../utils/t3', async () => {
    const actual = await vi.importActual<typeof import('../utils/t3')>('../utils/t3');
    return {
        ...actual,
        withT3: (creds: { apiKey: string }, fn: () => Promise<unknown>) => { keysUsed.push(creds.apiKey); return actual.withT3(creds, fn); },
        isT3Configured: () => Boolean(process.env.T3_API_KEY),
        t3Mode: () => mode,
        t3WritesAllowed: () => mode !== 'read-only',
        t3PackagePermissions: (...a: unknown[]) => t3.permissions(...a),
        t3TransferInputs: (...a: unknown[]) => t3.inputs(...a),
        t3Destination: (...a: unknown[]) => t3.destination(...a),
        t3Transporter: (...a: unknown[]) => t3.transporter(...a),
        t3EligibleTransferPackages: (...a: unknown[]) => t3.eligible(...a),
        t3CreateTransfer: (...a: unknown[]) => t3.create(...a),
        t3RecentOutgoing: (...a: unknown[]) => t3.outgoing(...a),
    };
});

import { handler } from '../t3-create-transfer';
import { T3Error } from '../utils/t3';
import { encryptSecret } from '../utils/metrcConnections';

process.env.METRC_CONNECTION_KEY = 'unit-test-connection-key-0123456789';

const TAG_A = '1A40C0300000B55000135918';
const TAG_B = '1A40C0300000B55000135919';
const auth = { authorization: 'Bearer good' };
const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
const director = { userId: 'u1', companyId: COMPANY, role: 'director', departments: [] };
const technician = { ...director, role: 'technician' };

const PERSONAL_KEY = 'personal-key-u1-0123456789abcdef';
const personalRow: ConnectionRow = {
    id: 'conn-u1', company_id: COMPANY, scope: 'user', user_id: 'u1',
    api_key_encrypted: encryptSecret(PERSONAL_KEY), api_key_hint: 'cdef', mode: 'live', status: 'active',
    metrc_username: 'cwade', metrc_hostname: 'mo.metrc.com', has_t3plus: true, t3plus_tier: 'Team', api_access_level: 'full',
    licenses: [], sync_licenses: null, t3_seat_registered: true, last_verified_at: null, last_synced_at: null, last_error: null, last_error_at: null,
    created_by: 'u1', created_by_name: 'Chris', created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
};
/** A self-serve, active, paying account — the shape that makes billing bite when enforced. */
const selfServe = { company_id: COMPANY, billing_mode: 'self_serve', subscription_status: 'active', paid_metrc_seats: 1, trial_ends_at: null, grace_period_ends_at: null };

const body = {
    licenseNumber: 'CUL000030',
    header: { recipientLicense: 'DIS000104', invoiceNumber: '4934', deliveryDate: '2026-09-11', transferType: 'Unaffiliated Transfer', plannedRoute: 'I-44', paymentTermDays: '30' },
    transporter: {
        transporterLicense: 'TRA000033', phone: '3146272579', driverName: 'Tony', driverOccupationalLicense: 'AGT001928', driverLicense: 'G200051004',
        vehicleMake: 'Ford', vehicleModel: 'T250', licensePlate: '76H-3KD', registration: 'Van 1',
    },
    packages: [
        { tag: TAG_A, grossWeightG: 25, wholesalePrice: 140 },
        { tag: TAG_B, grossWeightG: 25, wholesalePrice: 140 },
    ],
    submit: false,
};

function call(payload: unknown, headers: Record<string, string> = auth) {
    return handler(
        { httpMethod: 'POST', headers, body: JSON.stringify(payload) } as Parameters<typeof handler>[0],
        {} as Parameters<typeof handler>[1],
    ) as Promise<{ statusCode: number; body: string }>;
}

beforeEach(() => {
    setMode('read-only');
    process.env.MANIFEST_COMPANY_IDS = COMPANY;
    process.env.T3_API_KEY = 'k';
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.BILLING_SHADOW_MODE;
    resolveContext.mockReset();
    resolveContext.mockImplementation(async (header?: string) => (header === 'Bearer good' ? director : null));
    store.findConnection.mockReset().mockResolvedValue(null);
    billing.findBillingAccount.mockReset().mockResolvedValue(null);
    billing.userHasMetrcSeat.mockReset().mockResolvedValue(false);
    for (const fn of Object.values(t3)) fn.mockReset();
    t3.permissions.mockResolvedValue(['packages/active:new_transfer']);
    t3.inputs.mockResolvedValue({
        transferTypes: [
            { id: 7, name: 'Unaffiliated Transfer', forLicensedShipments: true, transactionType: 'Standard' },
            { id: 9, name: 'Wholesale Manifest', forLicensedShipments: true, transactionType: 'Wholesale' },
        ],
        unitsOfMeasure: [{ id: 4, name: 'Grams', abbreviation: 'g' }, { id: 3, name: 'Pounds', abbreviation: 'lb' }],
    });
    t3.destination.mockResolvedValue({ id: 501, licenseNumber: 'DIS000104', facilityName: 'Terrabis - Springfield' });
    t3.transporter.mockResolvedValue({ id: 77, licenseNumber: 'TRA000033', facilityName: 'Proper Transport' });
    t3.eligible.mockResolvedValue(new Map([[TAG_A, { id: 1001, label: TAG_A }], [TAG_B, { id: 1002, label: TAG_B }]]));
    t3.create.mockResolvedValue({ message: 'Dry run' });
    t3.outgoing.mockResolvedValue([]);
});

describe('t3-create-transfer gating', () => {
    it('requires a signed-in user', async () => {
        const res = await call(body, { authorization: 'Bearer forged' });
        expect(res.statusCode).toBe(401);
        expect(t3.create).not.toHaveBeenCalled();
    });

    it('requires the company to be allowlisted', async () => {
        process.env.MANIFEST_COMPANY_IDS = 'some-other-company';
        const res = await call(body);
        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body).error).toContain(COMPANY);
        expect(t3.create).not.toHaveBeenCalled();
    });

    it('is disabled when no company allowlist is configured', async () => {
        delete process.env.MANIFEST_COMPANY_IDS;
        const res = await call(body);
        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body).error).toMatch(/MANIFEST_COMPANY_IDS/);
    });

    it('lets a technician dry-run but not submit', async () => {
        setMode('live');
        resolveContext.mockResolvedValue(technician);
        const dry = await call(body);
        expect(dry.statusCode).toBe(200);
        const real = await call({ ...body, submit: true });
        expect(real.statusCode).toBe(403);
        expect(JSON.parse(real.body).code).toBe('ROLE');
        expect(t3.create).toHaveBeenCalledTimes(1);
    });

    it('checks the Metrc login can create transfers on the licence before submitting', async () => {
        setMode('live');
        t3.permissions.mockResolvedValue(['packages/active:view']);
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body)).toMatchObject({ code: 'NO_T3_PERMISSION', error: expect.stringContaining('CUL000030') });
        expect(t3.create).not.toHaveBeenCalled();
    });

    it('with billing enforced, a self-serve director needs a paid Metrc Writer seat to submit', async () => {
        setMode('live');
        process.env.BILLING_SHADOW_MODE = 'false';
        billing.findBillingAccount.mockResolvedValue(selfServe);
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(402);
        expect(JSON.parse(res.body)).toMatchObject({ code: 'METRC_SEAT_REQUIRED', upgradePath: '/settings?section=billing', billing: { subscriptionStatus: 'active' } });
        expect(t3.create).not.toHaveBeenCalled();
        expect((await call(body)).statusCode).toBe(200);
    });

    it('with billing enforced, a seated writer must submit under their own Metrc login, not the company key', async () => {
        setMode('live');
        process.env.BILLING_SHADOW_MODE = 'false';
        billing.findBillingAccount.mockResolvedValue(selfServe);
        billing.userHasMetrcSeat.mockResolvedValue(true);
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(402);
        expect(JSON.parse(res.body).code).toBe('METRC_CONNECTION_REQUIRED');
        expect(t3.create).not.toHaveBeenCalled();
    });

    it('with billing enforced and an expired trial, even the dry run\'s submit is refused with TRIAL_EXPIRED', async () => {
        setMode('live');
        process.env.BILLING_SHADOW_MODE = 'false';
        billing.findBillingAccount.mockResolvedValue({ ...selfServe, subscription_status: 'trial_expired', paid_metrc_seats: 0 });
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(402);
        expect(JSON.parse(res.body).code).toBe('TRIAL_EXPIRED');
    });

    it('in shadow mode a self-serve director without a seat still submits (on the company key)', async () => {
        setMode('live');
        billing.findBillingAccount.mockResolvedValue(selfServe);
        t3.create.mockResolvedValue({ message: 'Success' });
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(200);
        expect(t3.create).toHaveBeenCalledTimes(1);
    });

    it('explains when T3 is not configured', async () => {
        delete process.env.T3_API_KEY;
        const res = await call(body);
        expect(res.statusCode).toBe(503);
        expect(JSON.parse(res.body).code).toBe('NOT_CONFIGURED');
    });

    it('refuses to submit in read-only mode without touching T3', async () => {
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body).code).toBe('READ_ONLY');
        expect(t3.create).not.toHaveBeenCalled();
    });
});

describe('t3-create-transfer dry run', () => {
    it('resolves ids and forwards a payload without submit', async () => {
        const res = await call(body);
        expect(res.statusCode).toBe(200);
        const out = JSON.parse(res.body);
        expect(out).toMatchObject({ mode: 'read-only', submitted: false, message: 'Dry run', manifestNumber: null, transferId: null });
        expect(out.resolved).toMatchObject({ recipient: { id: 501 }, transporter: { id: 77 }, transferType: { id: 7, name: 'Unaffiliated Transfer' }, packageCount: 2, totalWholesale: 280 });

        expect(t3.create).toHaveBeenCalledTimes(1);
        const [license, payload, submit] = t3.create.mock.calls[0] as [string, { destinations: Record<string, unknown>[] }, boolean];
        expect(license).toBe('CUL000030');
        expect(submit).toBe(false);
        expect(payload.destinations[0]).toMatchObject({ recipientId: 501, transferTypeId: 7, invoiceNumber: '4934' });
        expect(payload.destinations[0].packages).toEqual([
            { id: 1001, wholesalePrice: 140, grossWeight: 25, grossUnitOfWeightId: 4 },
            { id: 1002, wholesalePrice: 140, grossWeight: 25, grossUnitOfWeightId: 4 },
        ]);
        expect(t3.outgoing).not.toHaveBeenCalled();
    });

    it('lists the available types when the name is unknown to Metrc', async () => {
        const res = await call({ ...body, header: { ...body.header, transferType: 'Affiliated Transfer' } });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toMatch(/no transfer type named "Affiliated Transfer".*Unaffiliated Transfer, Wholesale Manifest/);
    });

    it('reports an unknown recipient or transporter licence', async () => {
        t3.destination.mockResolvedValue(null);
        let res = await call(body);
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toMatch(/no transfer destination with licence DIS000104/);

        t3.destination.mockResolvedValue({ id: 501, licenseNumber: 'DIS000104', facilityName: 'x' });
        t3.transporter.mockResolvedValue(null);
        res = await call(body);
        expect(JSON.parse(res.body).error).toMatch(/no transporter with licence TRA000033/);
    });

    it('names packages Metrc will not transfer', async () => {
        t3.eligible.mockResolvedValue(new Map([[TAG_A, { id: 1001, label: TAG_A }]]));
        const res = await call(body);
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body)).toMatchObject({ tags: [TAG_B] });
    });

    it('validates the body before calling T3', async () => {
        const res = await call({ ...body, packages: [{ tag: 'not-a-tag' }] });
        expect(res.statusCode).toBe(400);
        expect(t3.inputs).not.toHaveBeenCalled();
    });

    it('passes T3 errors through with their status', async () => {
        t3.inputs.mockRejectedValue(new T3Error('The Metrc login cannot open the New Transfer form on CUL000030.', 403, 'METRC_RESOURCE_UNAUTHORIZED'));
        const res = await call(body);
        expect(res.statusCode).toBe(403);
        expect(JSON.parse(res.body)).toMatchObject({ code: 'METRC_RESOURCE_UNAUTHORIZED' });
    });
});

describe('t3-create-transfer submit', () => {
    it('submits in live mode and reports the new manifest number', async () => {
        setMode('live');
        t3.create.mockResolvedValue({ message: 'Success' });
        t3.outgoing
            .mockResolvedValueOnce([{ id: 10, manifestNumber: '0002077900', recipientFacilityLicenseNumber: 'DIS000104' }])
            .mockResolvedValueOnce([
                { id: 11, manifestNumber: '0002077929', recipientFacilityLicenseNumber: 'DIS000104' },
                { id: 10, manifestNumber: '0002077900', recipientFacilityLicenseNumber: 'DIS000104' },
            ]);
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({ mode: 'live', submitted: true, message: 'Success', manifestNumber: '0002077929', transferId: 11, warnings: [] });
        expect(t3.create.mock.calls[0][2]).toBe(true);
    });

    it('warns when the new transfer is not listed yet', async () => {
        setMode('sandbox');
        t3.create.mockResolvedValue({ message: 'Success' });
        t3.outgoing.mockResolvedValue([]);
        const res = await call({ ...body, submit: true });
        const out = JSON.parse(res.body);
        expect(out.manifestNumber).toBeNull();
        expect(out.warnings[0]).toMatch(/not listed yet/);
    }, 10_000);

    it('submits under the writer\'s personal Metrc login when they have one, even though the company reads on the deploy key', async () => {
        setMode('live');
        process.env.BILLING_SHADOW_MODE = 'false';
        billing.findBillingAccount.mockResolvedValue(selfServe);
        billing.userHasMetrcSeat.mockResolvedValue(true);
        store.findConnection.mockImplementation(async (_c: string, sel?: { scope?: string; userId?: string }) =>
            sel?.scope === 'user' && sel.userId === 'u1' ? personalRow : null);
        t3.create.mockResolvedValue({ message: 'Success' });
        keysUsed.length = 0;
        const res = await call({ ...body, submit: true });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({ mode: 'live', submitted: true });
        // The permission check and the submit itself both ran under the personal key, never the deploy key.
        expect(keysUsed).toEqual([PERSONAL_KEY, PERSONAL_KEY]);

        keysUsed.length = 0;
        expect((await call(body)).statusCode).toBe(200);
        expect(keysUsed).toEqual(['k']);
    });
});
