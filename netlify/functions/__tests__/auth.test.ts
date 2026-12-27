import { describe, it, expect, vi, beforeEach } from 'vitest';

const sqlMock = vi.fn();
vi.mock('../utils/db', () => ({
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => sqlMock(strings.join('?').replace(/\s+/g, ' ').trim(), values),
    pool: {},
}));
const ensureBillingAccount = vi.fn();
vi.mock('../utils/billing', () => ({ ensureBillingAccount: (...a: unknown[]) => ensureBillingAccount(...a) }));
const grantCredits = vi.fn();
vi.mock('../utils/aiCredits', () => ({ grantCredits: (...a: unknown[]) => grantCredits(...a) }));

import { authorize, contextForAuth0User, isDisposableEmail, provisionTrialForNewCompany } from '../utils/auth';
import type { AuthenticatedContext } from '../utils/auth';

function makeContext(role: string, departments: string[] = []): AuthenticatedContext {
    return {
        userId: 'test-user',
        companyId: 'test-company',
        role: role as any,
        departments: departments as any,
    };
}

describe('authorize', () => {
    describe('role hierarchy', () => {
        it('admin can access everything', () => {
            const ctx = makeContext('admin');
            expect(authorize(ctx, 'admin')).toBeNull();
            expect(authorize(ctx, 'director')).toBeNull();
            expect(authorize(ctx, 'department_manager')).toBeNull();
            expect(authorize(ctx, 'technician')).toBeNull();
        });

        it('director can access director, department_manager, and technician', () => {
            const ctx = makeContext('director');
            expect(authorize(ctx, 'admin')).not.toBeNull();
            expect(authorize(ctx, 'director')).toBeNull();
            expect(authorize(ctx, 'department_manager')).toBeNull();
            expect(authorize(ctx, 'technician')).toBeNull();
        });

        it('department_manager can access department_manager and technician', () => {
            const ctx = makeContext('department_manager');
            expect(authorize(ctx, 'admin')).not.toBeNull();
            expect(authorize(ctx, 'director')).not.toBeNull();
            expect(authorize(ctx, 'department_manager')).toBeNull();
            expect(authorize(ctx, 'technician')).toBeNull();
        });

        it('technician can only access technician-level', () => {
            const ctx = makeContext('technician');
            expect(authorize(ctx, 'admin')).not.toBeNull();
            expect(authorize(ctx, 'director')).not.toBeNull();
            expect(authorize(ctx, 'department_manager')).not.toBeNull();
            expect(authorize(ctx, 'technician')).toBeNull();
        });
    });

    describe('department checks', () => {
        it('admin bypasses department check', () => {
            const ctx = makeContext('admin', []);
            expect(authorize(ctx, 'technician', 'cultivation')).toBeNull();
        });

        it('director bypasses department check', () => {
            const ctx = makeContext('director', []);
            expect(authorize(ctx, 'technician', 'cultivation')).toBeNull();
        });

        it('department_manager with matching department passes', () => {
            const ctx = makeContext('department_manager', ['cultivation', 'trim']);
            expect(authorize(ctx, 'technician', 'cultivation')).toBeNull();
        });

        it('department_manager without matching department is denied', () => {
            const ctx = makeContext('department_manager', ['extraction']);
            const result = authorize(ctx, 'technician', 'cultivation');
            expect(result).not.toBeNull();
            expect(result?.statusCode).toBe(403);
        });

        it('technician without matching department is denied', () => {
            const ctx = makeContext('technician', ['trim']);
            const result = authorize(ctx, 'technician', 'cultivation');
            expect(result).not.toBeNull();
        });

        it('technician with matching department passes', () => {
            const ctx = makeContext('technician', ['cultivation']);
            expect(authorize(ctx, 'technician', 'cultivation')).toBeNull();
        });
    });

    describe('response format', () => {
        it('returns null when authorized', () => {
            expect(authorize(makeContext('admin'), 'technician')).toBeNull();
        });

        it('returns 403 with error message when denied', () => {
            const result = authorize(makeContext('technician'), 'admin');
            expect(result).toEqual({
                statusCode: 403,
                body: JSON.stringify({ error: 'Forbidden: insufficient permissions' }),
            });
        });
    });

    describe('unknown role', () => {
        it('denies access for unknown roles', () => {
            const ctx = makeContext('unknown');
            expect(authorize(ctx, 'technician')).not.toBeNull();
        });
    });
});

// ---------------------------------------------------------------------------
// Provisioning (self-serve billing, plan §9.2)
// ---------------------------------------------------------------------------

const SUB = 'auth0|new-user';
const NEW_COMPANY = 'cccccccc-0000-0000-0000-000000000001';
const NEW_USER = 'uuuuuuuu-0000-0000-0000-000000000001';

/**
 * In-memory stand-in for the handful of queries contextForAuth0User runs.
 * `users` / `profiles` are the rows the fake finds; `legacySchema` makes the
 * 074 permission columns throw 42703 like a database before the migration.
 */
function fakeDb(opts: { users?: Array<Record<string, unknown>>; profiles?: Array<Record<string, unknown>>; legacySchema?: boolean } = {}) {
    const users = opts.users ?? [];
    const profiles = opts.profiles ?? [];
    const writes: Array<{ text: string; values: unknown[] }> = [];
    sqlMock.mockImplementation(async (text: string, values: unknown[]) => {
        const undefinedColumn = Object.assign(new Error('column does not exist'), { code: '42703' });
        if (text.startsWith('SELECT') && text.includes('FROM users')) {
            if (opts.legacySchema && text.includes('can_view_financials')) throw undefinedColumn;
            const byExternal = text.includes('external_id');
            const row = users.find(u => (byExternal ? u.external_id === values[0] : u.email === values[0]));
            return { rows: row ? [row] : [] };
        }
        if (text.startsWith('SELECT') && text.includes('FROM trimmer_profiles')) {
            if (opts.legacySchema && text.includes('can_view_financials')) throw undefinedColumn;
            const row = profiles.find(p => String(p.email).toLowerCase() === String(values[0]).toLowerCase());
            return { rows: row ? [row] : [] };
        }
        writes.push({ text, values });
        if (text.startsWith('INSERT INTO companies')) return { rows: [{ id: NEW_COMPANY }] };
        if (text.startsWith('INSERT INTO users')) {
            const profile = profiles[0];
            return { rows: [{ id: NEW_USER, company_id: profile?.company_id ?? NEW_COMPANY, role: profile?.role ?? 'admin', departments: profile?.departments ?? [] }] };
        }
        if (text.startsWith('UPDATE users SET license_scope') && opts.legacySchema) throw undefinedColumn;
        return { rows: [] };
    });
    return writes;
}

const claims = (over: Record<string, unknown> = {}) => ({ sub: SUB, email: 'owner@greenvalley.com', name: 'Sarah', email_verified: true, ...over });

beforeEach(() => {
    sqlMock.mockReset();
    ensureBillingAccount.mockReset().mockResolvedValue({});
    grantCredits.mockReset();
    delete process.env.BILLING_DISPOSABLE_DOMAINS;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('trial anti-abuse helpers', () => {
    it('knows disposable domains, including extras from BILLING_DISPOSABLE_DOMAINS', () => {
        expect(isDisposableEmail('a@mailinator.com')).toBe(true);
        expect(isDisposableEmail('a@GreenValley.com')).toBe(false);
        expect(isDisposableEmail('a@burner.example')).toBe(false);
        process.env.BILLING_DISPOSABLE_DOMAINS = ' burner.example, other.test';
        expect(isDisposableEmail('a@burner.example')).toBe(true);
        expect(isDisposableEmail(null)).toBe(false);
    });
});

describe('contextForAuth0User provisioning', () => {
    it('gives a brand-new company a trialing billing account with the starter credits', async () => {
        const writes = fakeDb();
        const ctx = await contextForAuth0User(claims());
        expect(ctx).toMatchObject({ userId: NEW_USER, companyId: NEW_COMPANY, role: 'admin' });
        expect(writes.map(w => w.text.split(' ').slice(0, 3).join(' '))).toEqual(['INSERT INTO companies', 'INSERT INTO users', 'INSERT INTO trimmer_profiles']);
        expect(ensureBillingAccount).toHaveBeenCalledTimes(1);
        const [companyId, opts, deps] = ensureBillingAccount.mock.calls[0];
        expect(companyId).toBe(NEW_COMPANY);
        expect(opts).toEqual({ billingEmail: 'owner@greenvalley.com', withholdStarterCredits: null });
        // The ledger's grantCredits is what ensureBillingAccount receives.
        await deps.grantCredits({ companyId: NEW_COMPANY });
        expect(grantCredits).toHaveBeenCalledWith({ companyId: NEW_COMPANY });
    });

    it('still grants the starter credits when the token carries no email_verified claim (sign-up does not verify email)', async () => {
        fakeDb();
        await contextForAuth0User(claims({ email_verified: undefined }));
        expect(ensureBillingAccount.mock.calls[0][1]).toEqual({ billingEmail: 'owner@greenvalley.com', withholdStarterCredits: null });

        fakeDb();
        await contextForAuth0User(claims({ email_verified: false }));
        expect(ensureBillingAccount.mock.calls[1][1]).toEqual({ billingEmail: 'owner@greenvalley.com', withholdStarterCredits: null });
    });

    it('withholds the starter credits for a disposable email but still opens the trial row', async () => {
        fakeDb();
        await contextForAuth0User(claims({ email: 'x@mailinator.com' }));
        expect(ensureBillingAccount.mock.calls[0][1]).toEqual({ billingEmail: 'x@mailinator.com', withholdStarterCredits: 'disposable_email' });
    });

    it('never fails sign-in when billing provisioning throws (tables not migrated yet)', async () => {
        fakeDb();
        ensureBillingAccount.mockRejectedValue(Object.assign(new Error('relation "billing_accounts" does not exist'), { code: '42P01' }));
        const ctx = await contextForAuth0User(claims());
        expect(ctx?.companyId).toBe(NEW_COMPANY);
    });

    it('provisionTrialForNewCompany returns the row (null on failure) and uses a caller-supplied ledger, for billing-status', async () => {
        const row = { company_id: NEW_COMPANY, subscription_status: 'trialing' };
        ensureBillingAccount.mockResolvedValue(row);
        const ledger = { grantCredits: vi.fn() };
        expect(await provisionTrialForNewCompany(NEW_COMPANY, 'owner@greenvalley.com', ledger)).toBe(row);
        expect(ensureBillingAccount).toHaveBeenCalledWith(NEW_COMPANY, { billingEmail: 'owner@greenvalley.com', withholdStarterCredits: null }, ledger);
        expect(grantCredits).not.toHaveBeenCalled();

        expect(await provisionTrialForNewCompany(NEW_COMPANY, null, ledger)).toBe(row);
        expect(ensureBillingAccount).toHaveBeenLastCalledWith(NEW_COMPANY, { billingEmail: null, withholdStarterCredits: null }, ledger);

        ensureBillingAccount.mockRejectedValue(new Error('no db'));
        expect(await provisionTrialForNewCompany(NEW_COMPANY, 'owner@greenvalley.com', ledger)).toBeNull();
    });

    it('does not provision billing for an existing user, and exposes the 074 permission columns on the context', async () => {
        fakeDb({ users: [{ id: 'u1', company_id: 'c1', external_id: SUB, role: 'technician', departments: ['trim'], license_scope: ['CUL000030'], can_view_financials: false, metrc_write_seat: true }] });
        const ctx = await contextForAuth0User(claims());
        expect(ctx).toEqual({ userId: 'u1', companyId: 'c1', role: 'technician', departments: ['trim'], licenseScope: ['CUL000030'], canViewFinancials: false, metrcWriteSeat: true });
        expect(ensureBillingAccount).not.toHaveBeenCalled();
    });

    it('falls back to the pre-074 select and leaves the permission fields undefined', async () => {
        fakeDb({ legacySchema: true, users: [{ id: 'u1', company_id: 'c1', external_id: SUB, role: 'director', departments: [] }] });
        const ctx = await contextForAuth0User(claims());
        expect(ctx).toEqual({ userId: 'u1', companyId: 'c1', role: 'director', departments: [] });
    });

    it('copies licence scope and financial visibility from the invite profile to the new users row', async () => {
        const writes = fakeDb({
            profiles: [{ profile_id: 'p1', company_id: 'c9', role: 'department_manager', profile_name: 'Pat', departments: ['compliance'], email: 'Pat@GreenValley.com', license_scope: ['CUL000030', 'MAN000043'], can_view_financials: true, metrc_write_seat_requested: true }],
        });
        const ctx = await contextForAuth0User(claims({ email: 'pat@greenvalley.com', name: 'Pat' }));
        expect(ctx).toEqual({ userId: NEW_USER, companyId: 'c9', role: 'department_manager', departments: ['compliance'], licenseScope: ['CUL000030', 'MAN000043'], canViewFinancials: true, metrcWriteSeat: false });
        const copy = writes.find(w => w.text.startsWith('UPDATE users SET license_scope'));
        expect(copy?.values).toEqual([['CUL000030', 'MAN000043'], true, NEW_USER]);
        // The paid seat is never copied: only billing-metrc-seats may set users.metrc_write_seat.
        expect(writes.some(w => /metrc_write_seat\b/.test(w.text))).toBe(false);
        // Joining an existing company never opens a new billing account.
        expect(ensureBillingAccount).not.toHaveBeenCalled();
    });

    it('accepts an invite on a pre-074 database without the permission copy', async () => {
        const writes = fakeDb({ legacySchema: true, profiles: [{ profile_id: 'p1', company_id: 'c9', role: 'technician', profile_name: 'Pat', departments: ['trim'], email: 'pat@greenvalley.com' }] });
        const ctx = await contextForAuth0User(claims({ email: 'pat@greenvalley.com' }));
        expect(ctx).toEqual({ userId: NEW_USER, companyId: 'c9', role: 'technician', departments: ['trim'] });
        expect(writes.some(w => w.text.startsWith('UPDATE users SET license_scope'))).toBe(false);
    });
});
