/**
 * utils/readScope — requireRead 403s, loadReadScope from users (+ pre-migration
 * 42703 fallback), the licence filter parameter.
 *
 *     npx vitest run netlify/functions/__tests__/readScope.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const sql = vi.fn();
vi.mock('../utils/db', () => ({ sql: (...a: unknown[]) => sql(...a), pool: {} }));

import {
    _resetReadScopeWarnings,
    inLicenseScope,
    licenseScopeParam,
    loadReadScope,
    normalizeLicenseScope,
    requireRead,
    strictReadsEnabled,
} from '../utils/readScope';
import type { AuthenticatedContext } from '../utils/auth';

const ctx = (over: Partial<AuthenticatedContext> = {}): AuthenticatedContext => ({
    userId: 'u1', companyId: 'c1', role: 'technician', departments: ['trim'], ...over,
});

const undefinedColumn = () => Object.assign(new Error('column "license_scope" does not exist'), { code: '42703' });

beforeEach(() => {
    sql.mockReset();
    _resetReadScopeWarnings();
    delete process.env.RBAC_STRICT_READS;
});
afterEach(() => {
    delete process.env.RBAC_STRICT_READS;
});

describe('requireRead', () => {
    it('returns null when the department may read the entity', () => {
        expect(requireRead(ctx({ departments: ['trim'] }), 'packages')).toBeNull();
        expect(requireRead(ctx({ role: 'director', departments: [] }), 'plants')).toBeNull();
    });

    it('returns a 403 JSON response when it may not', () => {
        const denied = requireRead(ctx({ departments: ['trim'] }), 'plants');
        expect(denied?.statusCode).toBe(403);
        expect(JSON.parse(denied!.body)).toMatchObject({ code: 'READ_SCOPE', entity: 'plants' });
    });

    it('legacy zero-department users pass unless RBAC_STRICT_READS=true', () => {
        expect(strictReadsEnabled()).toBe(false);
        expect(requireRead(ctx({ departments: [] }), 'plants')).toBeNull();
        process.env.RBAC_STRICT_READS = 'true';
        expect(strictReadsEnabled()).toBe(true);
        expect(requireRead(ctx({ departments: [] }), 'plants')?.statusCode).toBe(403);
        expect(requireRead(ctx({ role: 'admin', departments: [] }), 'plants')).toBeNull();
    });
});

describe('loadReadScope', () => {
    it('reads license_scope and can_view_financials from users', async () => {
        sql.mockResolvedValueOnce({ rows: [{ license_scope: ['CUL00001', 'MAN00002'], can_view_financials: true }] });
        const scope = await loadReadScope(ctx());
        expect(scope).toEqual({ licenseScope: ['CUL00001', 'MAN00002'], canViewFinancials: true });
        const [strings, ...params] = sql.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
        expect(strings.join('?').replace(/\s+/g, ' ')).toContain('SELECT license_scope, can_view_financials FROM users WHERE id = ? AND company_id = ?');
        expect(params).toEqual(['u1', 'c1']);
    });

    it('empty license_scope means all licences; false hides financials', async () => {
        sql.mockResolvedValueOnce({ rows: [{ license_scope: [], can_view_financials: false }] });
        expect(await loadReadScope(ctx())).toEqual({ licenseScope: null, canViewFinancials: false });
    });

    it('admin / director skip the query: never licence-scoped, always see financials', async () => {
        expect(await loadReadScope(ctx({ role: 'director', departments: [] }))).toEqual({ licenseScope: null, canViewFinancials: true });
        expect(sql).not.toHaveBeenCalled();
    });

    it('falls back to role defaults before migration 074 (42703)', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        sql.mockRejectedValue(undefinedColumn());
        expect(await loadReadScope(ctx({ role: 'technician', departments: ['trim'] }))).toEqual({ licenseScope: null, canViewFinancials: false });
        expect(await loadReadScope(ctx({ role: 'department_manager', departments: ['procurement'] }))).toEqual({ licenseScope: null, canViewFinancials: true });
        expect(await loadReadScope(ctx({ role: 'department_manager', departments: ['cultivation'] }))).toEqual({ licenseScope: null, canViewFinancials: false });
        expect(warn).toHaveBeenCalledTimes(1); // warned once, not per request
        warn.mockRestore();
    });

    it('uses role defaults for can_view_financials when the column is NULL or the user row is missing', async () => {
        sql.mockResolvedValueOnce({ rows: [{ license_scope: null, can_view_financials: null }] });
        expect(await loadReadScope(ctx({ role: 'department_manager', departments: ['compliance'] }))).toEqual({ licenseScope: null, canViewFinancials: true });
        sql.mockResolvedValueOnce({ rows: [] });
        expect(await loadReadScope(ctx())).toEqual({ licenseScope: null, canViewFinancials: false });
    });

    it('rethrows other database errors', async () => {
        sql.mockRejectedValue(Object.assign(new Error('boom'), { code: '57P01' }));
        await expect(loadReadScope(ctx())).rejects.toThrow('boom');
    });
});

describe('licence filter helpers', () => {
    it('licenseScopeParam is null for unscoped users and the list otherwise', () => {
        expect(licenseScopeParam({ licenseScope: null, canViewFinancials: false })).toBeNull();
        expect(licenseScopeParam({ licenseScope: [], canViewFinancials: false })).toBeNull();
        expect(licenseScopeParam({ licenseScope: ['CUL1'], canViewFinancials: false })).toEqual(['CUL1']);
        expect(licenseScopeParam(['CUL1', 'CUL2'])).toEqual(['CUL1', 'CUL2']);
        expect(licenseScopeParam(undefined)).toBeNull();
    });

    it('inLicenseScope lets NULL licences through and filters the rest', () => {
        const scope = ['CUL1'];
        expect(inLicenseScope('CUL1', scope)).toBe(true);
        expect(inLicenseScope('MAN9', scope)).toBe(false);
        expect(inLicenseScope(null, scope)).toBe(true);
        expect(inLicenseScope('MAN9', null)).toBe(true);
    });

    it('normalizeLicenseScope accepts arrays, Postgres literals and JSON', () => {
        expect(normalizeLicenseScope(['A', ' B ', ''])).toEqual(['A', 'B']);
        expect(normalizeLicenseScope('{CUL1,"MAN 2"}')).toEqual(['CUL1', 'MAN 2']);
        expect(normalizeLicenseScope('["X"]')).toEqual(['X']);
        expect(normalizeLicenseScope(null)).toBeNull();
        expect(normalizeLicenseScope([])).toBeNull();
        expect(normalizeLicenseScope(42)).toBeNull();
    });
});
