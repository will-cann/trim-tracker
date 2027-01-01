import { describe, it, expect, vi, beforeEach } from 'vitest';

const sqlMock = vi.fn();
const poolConnect = vi.fn();
vi.mock('../utils/db', () => ({
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => sqlMock(strings.join('?').replace(/\s+/g, ' ').trim(), values),
    pool: { connect: (...a: unknown[]) => poolConnect(...a) },
}));
const ensureBillingAccount = vi.fn();
vi.mock('../utils/billing', () => ({ ensureBillingAccount: (...a: unknown[]) => ensureBillingAccount(...a) }));
const grantCredits = vi.fn();
vi.mock('../utils/aiCredits', () => ({ grantCredits: (...a: unknown[]) => grantCredits(...a) }));
const provisionDefaultSopsForNewCompany = vi.fn();
vi.mock('../utils/seedCultivationSops', () => ({
    provisionDefaultSopsForNewCompany: (...a: unknown[]) => provisionDefaultSopsForNewCompany(...a),
}));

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

type Row = Record<string, unknown>;
interface Tables { companies: Row[]; users: Row[]; profiles: Row[] }

const nthId = (prefix: string, n: number) => `${prefix}-0000-0000-0000-${String(n).padStart(12, '0')}`;

/**
 * In-memory stand-in for the queries contextForAuth0User runs, faithful
 * enough to reproduce the first-login race: the HTTP `sql` tag reads
 * committed rows; `pool.connect()` hands out clients whose transaction sees
 * committed rows plus its own uncommitted writes (READ COMMITTED), whose
 * `pg_advisory_xact_lock` is a per-key mutex released by COMMIT / ROLLBACK,
 * and whose writes only become visible to others on COMMIT. `legacySchema`
 * makes the 074 permission columns throw 42703 like a database before the
 * migration. Returns the committed writes in order plus the committed tables.
 */
function fakeDb(opts: { users?: Row[]; profiles?: Row[]; legacySchema?: boolean; failOn?: RegExp } = {}) {
    const committed: Tables = { companies: [], users: [...(opts.users ?? [])], profiles: [...(opts.profiles ?? [])] };
    const writes: Array<{ text: string; values: unknown[] }> = [];
    const undefinedColumn = () => Object.assign(new Error('column does not exist'), { code: '42703' });
    let companies = 0;
    let users = 0;

    const upsert = (table: Row[], row: Row) => {
        const i = table.findIndex(r => r.id === row.id);
        if (i >= 0) table[i] = row; else table.push(row);
    };
    /** Committed rows with the transaction's own rows layered on top. */
    const view = (local: Tables | null): Tables => {
        if (!local) return committed;
        const merge = (base: Row[], over: Row[]) => [...base.filter(r => !over.some(o => o.id === r.id)), ...over];
        return { companies: merge(committed.companies, local.companies), users: merge(committed.users, local.users), profiles: merge(committed.profiles, local.profiles) };
    };

    function exec(text: string, values: unknown[], local: Tables | null): { rows: Row[] } {
        const read = view(local);
        const write = local ?? committed;
        if (opts.failOn?.test(text)) throw new Error(`fake db: ${text.slice(0, 40)} failed`);
        if (text.startsWith('SELECT') && text.includes('FROM users')) {
            if (opts.legacySchema && text.includes('can_view_financials')) throw undefinedColumn();
            const byExternal = text.includes('external_id');
            const row = read.users.find(u => (byExternal ? u.external_id === values[0] : u.email === values[0]));
            return { rows: row ? [row] : [] };
        }
        if (text.startsWith('SELECT') && text.includes('FROM trimmer_profiles')) {
            if (opts.legacySchema && text.includes('can_view_financials')) throw undefinedColumn();
            const row = read.profiles.find(p => p.user_id == null && String(p.email).toLowerCase() === String(values[0]).toLowerCase());
            return { rows: row ? [row] : [] };
        }
        writes.push({ text, values });
        if (text.startsWith('INSERT INTO companies')) {
            const row = { id: nthId('cccccccc', ++companies), name: values[0] };
            write.companies.push(row);
            return { rows: [{ id: row.id }] };
        }
        if (text.startsWith('INSERT INTO users')) {
            const [company_id, external_id, email, name, role, departments] = text.includes('departments')
                ? values
                : [values[0], values[1], values[2], values[3], 'admin', []];
            if (read.users.some(u => u.email === email || u.external_id === external_id)) throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' });
            const row = { id: nthId('uuuuuuuu', ++users), company_id, external_id, email, name, role, departments };
            write.users.push(row);
            return { rows: [{ id: row.id, company_id, role, departments }] };
        }
        if (text.startsWith('INSERT INTO trimmer_profiles')) {
            write.profiles.push({ profile_id: `auto-${values[3]}`, company_id: values[0], name: values[1], role: 'admin', email: values[2], user_id: values[3] });
            return { rows: [] };
        }
        if (text.startsWith('UPDATE users SET external_id')) {
            const row = read.users.find(u => u.id === values[1]);
            if (row) upsert(write.users, { ...row, external_id: values[0] });
            return { rows: [] };
        }
        if (text.startsWith('UPDATE users SET license_scope')) {
            if (opts.legacySchema) throw undefinedColumn();
            const row = read.users.find(u => u.id === values[2]);
            if (row) upsert(write.users, { ...row, license_scope: values[0], can_view_financials: values[1] });
            return { rows: [] };
        }
        if (text.startsWith('UPDATE trimmer_profiles SET user_id')) {
            const row = read.profiles.find(p => p.profile_id === values[1]);
            if (row) {
                const i = write.profiles.findIndex(p => p.profile_id === row.profile_id);
                const next = { ...row, user_id: values[0] };
                if (i >= 0) write.profiles[i] = next; else write.profiles.push(next);
            }
            return { rows: [] };
        }
        throw new Error(`fake db: unexpected statement ${text}`);
    }

    sqlMock.mockImplementation(async (text: string, values: unknown[]) => exec(text, values, null));

    const locks = new Map<string, Promise<void>>();
    async function acquire(key: string): Promise<() => void> {
        const prev = locks.get(key) ?? Promise.resolve();
        let release!: () => void;
        const mine = new Promise<void>(r => { release = r; });
        locks.set(key, prev.then(() => mine));
        await prev;
        return release;
    }

    const clients: Array<{ statements: string[]; release: ReturnType<typeof vi.fn> }> = [];
    poolConnect.mockImplementation(async () => {
        let local: Tables | null = null;
        const held: Array<() => void> = [];
        const statements: string[] = [];
        const end = () => { held.splice(0).forEach(r => r()); local = null; };
        const client = {
            statements,
            release: vi.fn(),
            async query(raw: string, values: unknown[] = []) {
                const text = raw.replace(/\$\d+/g, '?').replace(/\s+/g, ' ').trim();
                statements.push(text);
                if (text === 'BEGIN') { local = { companies: [], users: [], profiles: [] }; return { rows: [] }; }
                if (text === 'COMMIT') {
                    if (!local) throw new Error('COMMIT outside a transaction');
                    local.companies.forEach(r => upsert(committed.companies, r));
                    local.users.forEach(r => upsert(committed.users, r));
                    for (const p of local.profiles) {
                        const i = committed.profiles.findIndex(c => c.profile_id === p.profile_id);
                        if (i >= 0) committed.profiles[i] = p; else committed.profiles.push(p);
                    }
                    end();
                    return { rows: [] };
                }
                if (text === 'ROLLBACK') { end(); return { rows: [] }; }
                if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) /.test(text)) return { rows: [] };
                if (text.startsWith('SELECT pg_advisory_xact_lock')) {
                    if (!local) throw new Error('advisory xact lock outside a transaction');
                    held.push(await acquire(`${values[0]}:${values[1]}`));
                    return { rows: [] };
                }
                if (!local) throw new Error(`fake db: ${text.slice(0, 30)} on a client outside a transaction`);
                return exec(text, values, local);
            },
        };
        clients.push(client);
        return client;
    });

    return Object.assign(writes, { committed, clients });
}

const claims = (over: Record<string, unknown> = {}) => ({ sub: SUB, email: 'owner@greenvalley.com', name: 'Sarah', email_verified: true, ...over });

beforeEach(() => {
    sqlMock.mockReset();
    poolConnect.mockReset();
    ensureBillingAccount.mockReset().mockResolvedValue({});
    grantCredits.mockReset();
    provisionDefaultSopsForNewCompany.mockReset().mockResolvedValue(9);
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
        // Everything happens in one transaction that first takes the per-email advisory lock, and the client goes back to the pool.
        const [client] = writes.clients;
        expect(client.statements[0]).toBe('BEGIN');
        expect(client.statements[1]).toBe('SELECT pg_advisory_xact_lock(?, hashtext(?))');
        expect(client.statements.at(-1)).toBe('COMMIT');
        expect(client.release).toHaveBeenCalledTimes(1);
        expect(ensureBillingAccount).toHaveBeenCalledTimes(1);
        expect(provisionDefaultSopsForNewCompany).toHaveBeenCalledWith(NEW_COMPANY);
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

    it('never fails sign-in when billing or SOP provisioning throws (tables not migrated yet)', async () => {
        fakeDb();
        ensureBillingAccount.mockRejectedValue(Object.assign(new Error('relation "billing_accounts" does not exist'), { code: '42P01' }));
        provisionDefaultSopsForNewCompany.mockRejectedValue(new Error('relation "process_templates" does not exist'));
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
        expect(provisionDefaultSopsForNewCompany).not.toHaveBeenCalled();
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
        expect(provisionDefaultSopsForNewCompany).not.toHaveBeenCalled();
    });

    it('accepts an invite on a pre-074 database without the permission copy', async () => {
        const writes = fakeDb({ legacySchema: true, profiles: [{ profile_id: 'p1', company_id: 'c9', role: 'technician', profile_name: 'Pat', departments: ['trim'], email: 'pat@greenvalley.com' }] });
        const ctx = await contextForAuth0User(claims({ email: 'pat@greenvalley.com' }));
        expect(ctx).toEqual({ userId: NEW_USER, companyId: 'c9', role: 'technician', departments: ['trim'] });
        expect(writes.some(w => w.text.startsWith('UPDATE users SET license_scope'))).toBe(false);
        // The failed probe was isolated in a savepoint so the transaction could still commit.
        const statements = writes.clients[0].statements;
        expect(statements.filter(s => s.startsWith('ROLLBACK TO SAVEPOINT')).length).toBeGreaterThan(0);
        expect(statements.at(-1)).toBe('COMMIT');
    });

    it('links the Auth0 sub to an existing account with the same email inside the locked transaction', async () => {
        const writes = fakeDb({ users: [{ id: 'u1', company_id: 'c1', external_id: null, email: 'owner@greenvalley.com', role: 'admin', departments: [] }] });
        const ctx = await contextForAuth0User(claims());
        expect(ctx).toMatchObject({ userId: 'u1', companyId: 'c1', role: 'admin' });
        expect(writes.map(w => w.text.split(' ').slice(0, 4).join(' '))).toEqual(['UPDATE users SET external_id']);
        expect(writes.committed.users[0].external_id).toBe(SUB);
        expect(writes.committed.companies).toHaveLength(0);
        expect(ensureBillingAccount).not.toHaveBeenCalled();
    });

    it('rolls back and signs nobody in when provisioning fails part-way, leaving no half-made company', async () => {
        const writes = fakeDb({ failOn: /^INSERT INTO trimmer_profiles/ });
        expect(await contextForAuth0User(claims())).toBeNull();
        const [client] = writes.clients;
        expect(client.statements.at(-1)).toBe('ROLLBACK');
        expect(client.release).toHaveBeenCalledTimes(1);
        expect(writes.committed.companies).toHaveLength(0);
        expect(writes.committed.users).toHaveLength(0);
        expect(ensureBillingAccount).not.toHaveBeenCalled();
    });
});

// ---------------------------------------------------------------------------
// Concurrent first logins: the SPA fires several authenticated requests at
// once and each function invocation resolves its own context.
// ---------------------------------------------------------------------------

describe('contextForAuth0User under concurrent first logins', () => {
    const CONCURRENCY = 5;

    it('creates exactly one company, user, roster profile and trial account for a brand-new sign-up', async () => {
        const writes = fakeDb();
        const contexts = await Promise.all(Array.from({ length: CONCURRENCY }, () => contextForAuth0User(claims())));

        expect(writes.committed.companies).toHaveLength(1);
        expect(writes.committed.users).toHaveLength(1);
        expect(writes.committed.profiles).toHaveLength(1);
        expect(writes.filter(w => w.text.startsWith('INSERT INTO companies'))).toHaveLength(1);
        expect(writes.filter(w => w.text.startsWith('INSERT INTO users'))).toHaveLength(1);
        expect(ensureBillingAccount).toHaveBeenCalledTimes(1);
        expect(ensureBillingAccount.mock.calls[0][0]).toBe(NEW_COMPANY);

        // Every request signs in as the same admin of the same company.
        expect(contexts).toHaveLength(CONCURRENCY);
        for (const ctx of contexts) expect(ctx).toMatchObject({ userId: NEW_USER, companyId: NEW_COMPANY, role: 'admin' });

        // Each request took the lock in its own transaction and released its client.
        expect(writes.clients).toHaveLength(CONCURRENCY);
        for (const client of writes.clients) {
            expect(client.statements.slice(0, 2)).toEqual(['BEGIN', 'SELECT pg_advisory_xact_lock(?, hashtext(?))']);
            expect(client.statements.at(-1)).toBe('COMMIT');
            expect(client.release).toHaveBeenCalledTimes(1);
        }
    });

    it('keys the lock on the email, so two Auth0 identities for one mailbox racing each other share one account', async () => {
        const writes = fakeDb();
        const [a, b] = await Promise.all([
            contextForAuth0User(claims({ sub: 'auth0|pw' })),
            contextForAuth0User(claims({ sub: 'google-oauth2|g' })),
        ]);
        expect(a?.companyId).toBe(NEW_COMPANY);
        expect(b?.companyId).toBe(NEW_COMPANY);
        expect(writes.committed.companies).toHaveLength(1);
        // The loser is linked by email (external_id overwritten) rather than given a second user and company.
        expect(writes.committed.users).toHaveLength(1);
        expect(writes.filter(w => w.text.startsWith('UPDATE users SET external_id'))).toHaveLength(1);
        expect(ensureBillingAccount).toHaveBeenCalledTimes(1);
    });

    it('joins an invited user to the inviting company once, linking the profile a single time', async () => {
        const writes = fakeDb({
            profiles: [{ profile_id: 'p1', company_id: 'c9', role: 'department_manager', profile_name: 'Pat', departments: ['compliance'], email: 'pat@greenvalley.com', license_scope: null, can_view_financials: true, metrc_write_seat_requested: false }],
        });
        const contexts = await Promise.all(Array.from({ length: CONCURRENCY }, () => contextForAuth0User(claims({ email: 'pat@greenvalley.com', name: 'Pat' }))));

        expect(writes.committed.companies).toHaveLength(0);
        expect(writes.committed.users).toHaveLength(1);
        expect(writes.filter(w => w.text.startsWith('INSERT INTO users'))).toHaveLength(1);
        expect(writes.filter(w => w.text.startsWith('UPDATE trimmer_profiles SET user_id'))).toHaveLength(1);
        expect(writes.committed.profiles[0].user_id).toBe(NEW_USER);
        for (const ctx of contexts) expect(ctx).toMatchObject({ userId: NEW_USER, companyId: 'c9', role: 'department_manager', departments: ['compliance'], canViewFinancials: true });
        expect(ensureBillingAccount).not.toHaveBeenCalled();
    });

    it('leaves an already-provisioned user alone: concurrent logins never open a transaction', async () => {
        const writes = fakeDb({ users: [{ id: 'u1', company_id: 'c1', external_id: SUB, role: 'technician', departments: ['trim'] }] });
        const contexts = await Promise.all(Array.from({ length: CONCURRENCY }, () => contextForAuth0User(claims())));
        for (const ctx of contexts) expect(ctx).toMatchObject({ userId: 'u1', companyId: 'c1' });
        expect(poolConnect).not.toHaveBeenCalled();
        expect(writes).toHaveLength(0);
    });
});
