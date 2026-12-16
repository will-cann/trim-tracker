import { describe, it, expect, vi, beforeEach } from 'vitest';

type SqlCall = { text: string; values: unknown[] };
const sqlCalls: SqlCall[] = [];
let sqlResponder: (text: string, values: unknown[]) => { rows: unknown[] } | Promise<{ rows: unknown[] }> = () => ({ rows: [] });

vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        sqlCalls.push({ text, values });
        return await sqlResponder(text, values);
    },
    pool: {},
}));

vi.mock('../utils/metrcConnectionStore', () => ({
    findConnection: async () => null,
    activeConnectionCompanyIds: async () => [],
}));

const resolveContext = vi.fn();
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: (...a: unknown[]) => resolveContext(...a) };
});

import { handler as telemetryHandler } from '../manifest-telemetry';
import { handler as analyticsHandler } from '../get-manifest-analytics';
import { recordManifestEvent, sessionIdFromHeaders, upsertManifestSession } from '../utils/manifestTelemetry';
import { aggregateManifestAnalytics, computePickSeconds, type DbManifestSessionRow } from '../utils/manifestAnalytics';
import { buildManifestOutcomesCsv, formatDuration } from '../../../src/components/Reports/format';

const COMPANY = 'c0ffee00-0000-0000-0000-000000000001';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const AUTH_HEADERS = { authorization: 'Bearer good' };

const sampleSnapshot = {
    id: SESSION_ID,
    orderNumber: 'Proper-5718',
    buyer: 'Key MO - Richmond Heights',
    buyerLicense: 'DIS000114',
    sourceName: 'Proper-5718.pdf',
    sourceKind: 'pdf' as const,
    isSample: false,
    deviceLayout: 'phone' as const,
    status: 'checked' as const,
    loadedAt: '2026-12-16T14:00:00.000Z',
    firstScanAt: '2026-12-16T14:01:00.000Z',
    lastScanAt: '2026-12-16T14:06:00.000Z',
    firstCheckedAt: '2026-12-16T14:06:30.000Z',
    completedAt: null,
    linesCount: 8,
    linesComplete: 8,
    packagesExpected: 14,
    packagesScanned: 14,
    unitsExpected: 280,
    unitsScanned: 280,
    wholesaleValue: 3420.5,
    originLicenses: ['MAN000043'],
    scanSources: { camera: 14 },
    metrcChecksCount: 1,
    metrcPackagesChecked: 14,
    metrcPackagesClean: 12,
    latestBadCount: 2,
    latestWarnCount: 0,
    issuesCaughtCounts: { wrong_lot: 1, wrong_quantity: 1 },
    issuesResolved: false,
    scanWarningsCount: 1,
    scanRejectsCount: 2,
    exportsCount: 0,
    emailsSentCount: 0,
    validationsCount: 0,
    validationsFailedCount: 0,
    transfersSubmittedCount: 0,
    manifestNumbers: [],
};

beforeEach(() => {
    sqlCalls.length = 0;
    sqlResponder = () => ({ rows: [] });
    process.env.MANIFEST_COMPANY_IDS = COMPANY;
    delete process.env.DEV_BYPASS_AUTH;
    resolveContext.mockReset();
    resolveContext.mockImplementation(async (header?: string) =>
        header === 'Bearer good' ? { userId: USER_ID, companyId: COMPANY, role: 'director', departments: [] } : null,
    );
});

describe('manifestTelemetry helpers', () => {
    it('extracts valid UUID session ids case-insensitively from headers', () => {
        expect(sessionIdFromHeaders({ 'X-Manifest-Session-Id': SESSION_ID.toUpperCase() })).toBe(SESSION_ID);
        expect(sessionIdFromHeaders({ 'x-manifest-session-id': 'not-a-uuid' })).toBeNull();
        expect(sessionIdFromHeaders({})).toBeNull();
    });

    it('swallows missing-table 42P01 errors in recordManifestEvent without throwing', async () => {
        sqlResponder = () => {
            const e = new Error('relation "manifest_events" does not exist') as Error & { code: string };
            e.code = '42P01';
            throw e;
        };
        const ok = await recordManifestEvent({ companyId: COMPANY, userId: USER_ID, eventType: 'packages_verified' });
        expect(ok).toBe(false);
    });

    it('merges existing session monotonically so caught issues and higher status are never lost', async () => {
        sqlResponder = (text) => {
            if (text.startsWith('SELECT status, loaded_at')) {
                return {
                    rows: [
                        {
                            status: 'submitted',
                            loaded_at: '2026-12-16T13:55:00.000Z',
                            first_scan_at: '2026-12-16T13:56:00.000Z',
                            last_scan_at: '2026-12-16T14:04:00.000Z',
                            first_checked_at: '2026-12-16T14:05:00.000Z',
                            completed_at: '2026-12-16T14:07:00.000Z',
                            origin_licenses: ['CUL000030'],
                            metrc_checks_count: 2,
                            issues_caught_counts: { wrong_lot: 2, lab_failed: 1 },
                            issues_resolved: false,
                            scan_warnings_count: 3,
                            scan_rejects_count: 1,
                            exports_count: 1,
                            emails_sent_count: 0,
                            validations_count: 1,
                            validations_failed_count: 0,
                            transfers_submitted_count: 1,
                            manifest_numbers: ['0002077929'],
                        },
                    ],
                };
            }
            return { rows: [] };
        };

        const res = await upsertManifestSession(COMPANY, USER_ID, {
            ...sampleSnapshot,
            status: 'checked',
            latestBadCount: 0,
            issuesCaughtCounts: { wrong_quantity: 1 },
            manifestNumbers: ['0002077937'],
        });

        expect(res.saved).toBe(true);
        const upsert = sqlCalls.find((c) => c.text.startsWith('INSERT INTO manifest_sessions'));
        expect(upsert).toBeDefined();
        // Status stays 'submitted' (higher than 'checked')
        expect(upsert!.values).toContain('submitted');
        // Multi-tenant guard on conflict update
        expect(upsert!.text).toContain('WHERE manifest_sessions.company_id = EXCLUDED.company_id');
        // Merged issues JSON contains both previous and new catches (total = 4)
        const issuesJson = upsert!.values.find((v) => typeof v === 'string' && v.includes('lab_failed')) as string;
        expect(JSON.parse(issuesJson)).toEqual({ wrong_lot: 2, wrong_quantity: 1, lab_failed: 1 });
        // Issues marked resolved because latestBadCount === 0 after Metrc check
        expect(upsert!.values).toContain(true);
        // Manifest numbers unioned
        const manifestsJson = upsert!.values.find((v) => typeof v === 'string' && v.includes('0002077929')) as string;
        expect(JSON.parse(manifestsJson)).toEqual(['0002077929', '0002077937']);
    });
});

describe('manifest-telemetry handler', () => {
    const call = (body: unknown, headers: Record<string, string> = AUTH_HEADERS) =>
        telemetryHandler(
            { httpMethod: 'POST', headers, body: JSON.stringify(body) } as Parameters<typeof telemetryHandler>[0],
            {} as Parameters<typeof telemetryHandler>[1],
        ) as Promise<{ statusCode: number; body: string }>;

    it('rejects unauthenticated requests and unsupported event types', async () => {
        expect((await call({ session: sampleSnapshot }, {})).statusCode).toBe(401);
        expect((await call({ event: { eventType: 'transfer_submitted' } })).statusCode).toBe(400);
        expect((await call({ session: { id: 'bad-id' } })).statusCode).toBe(400);
        expect((await call({})).statusCode).toBe(400);
    });

    it('saves both session snapshot and client milestone event', async () => {
        const res = await call({
            session: sampleSnapshot,
            event: { eventType: 'reconcile_completed', details: { bad: 2 } },
        });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body)).toMatchObject({ ok: true, sessionSaved: true, eventSaved: true });
        expect(sqlCalls.some((c) => c.text.startsWith('INSERT INTO manifest_sessions'))).toBe(true);
        expect(sqlCalls.some((c) => c.text.startsWith('INSERT INTO manifest_events'))).toBe(true);
    });
});

describe('manifestAnalytics aggregation & get-manifest-analytics handler', () => {
    const row = (overrides: Partial<DbManifestSessionRow> = {}): DbManifestSessionRow => ({
        id: SESSION_ID,
        user_id: USER_ID,
        picker_name: 'Chris Wade',
        picker_email: 'chris@propercannabis.com',
        order_number: 'Proper-5718',
        buyer: 'Key MO - Richmond Heights',
        buyer_license: 'DIS000114',
        source_kind: 'pdf',
        is_sample: false,
        device_layout: 'phone',
        status: 'submitted',
        loaded_at: '2026-12-15T14:00:00.000Z',
        first_scan_at: '2026-12-15T14:01:00.000Z',
        last_scan_at: '2026-12-15T14:05:00.000Z',
        completed_at: '2026-12-15T14:07:00.000Z', // 360s from first scan
        lines_count: 10,
        lines_complete: 10,
        packages_expected: 18,
        packages_scanned: 18,
        units_scanned: 360,
        wholesale_value: '4200.00',
        metrc_checks_count: 2,
        metrc_packages_checked: 18,
        issues_caught_total: 3,
        issues_caught_counts: { wrong_lot: 2, lucid_qr: 1 },
        issues_resolved: true,
        exports_count: 0,
        emails_sent_count: 0,
        validations_count: 1,
        validations_failed_count: 0,
        transfers_submitted_count: 1,
        manifest_numbers: ['0002077929'],
        updated_at: '2026-12-15T14:07:05.000Z',
        ...overrides,
    });

    it('computes pick duration and ignores idle overnight tabs (> 8h)', () => {
        expect(computePickSeconds(row())).toBe(360);
        expect(
            computePickSeconds(
                row({
                    first_scan_at: '2026-12-14T14:00:00.000Z',
                    completed_at: '2026-12-15T14:00:00.000Z',
                }),
            ),
        ).toBeNull();
    });

    it('aggregates KPIs, issue breakdown, pickers, channels and CSV export', () => {
        const s1 = row();
        const s2 = row({
            id: '33333333-3333-4333-8333-333333333333',
            user_id: '44444444-4444-4444-8444-444444444444',
            picker_name: 'Nick B',
            picker_email: 'nick@propercannabis.com',
            order_number: 'Proper-5720',
            source_kind: 'csv',
            device_layout: 'laptop',
            status: 'exported',
            loaded_at: '2026-12-16T10:00:00.000Z',
            first_scan_at: '2026-12-16T10:00:30.000Z',
            completed_at: '2026-12-16T10:04:30.000Z', // 240s
            packages_expected: 12,
            packages_scanned: 12,
            units_scanned: 240,
            wholesale_value: '1800.00',
            metrc_checks_count: 1,
            metrc_packages_checked: 12,
            issues_caught_total: 1,
            issues_caught_counts: { wrong_lot: 1 },
            issues_resolved: false,
            exports_count: 1,
            validations_count: 0,
            transfers_submitted_count: 0,
            manifest_numbers: [],
            updated_at: '2026-12-16T10:05:00.000Z',
        });

        const out = aggregateManifestAnalytics(
            [s2, s1],
            [{ event_type: 'packages_verified', total: 5, failed: 1, last_at: '2026-12-16T10:04:00.000Z' }],
            { windowDays: 30, includeSamples: false },
        );

        expect(out.summary).toMatchObject({
            ordersTotal: 2,
            ordersCompleted: 2,
            ordersWithIssuesCaught: 2,
            ordersWithIssuesResolved: 1,
            activePickers: 2,
            packagesScanned: 30,
            unitsScanned: 600,
            wholesaleValue: 6000,
            issuesCaughtTotal: 4,
            reconciliationIssuesTotal: 3,
            scanIssuesTotal: 1,
            transfersSubmittedTotal: 1,
            exportsTotal: 1,
            medianPickSeconds: 300, // median of 240 and 360
            casesPerMinute: 3, // 30 cases / 10 minutes
            functionEventsTotal: 5,
        });
        expect(out.issuesByType[0]).toMatchObject({ key: 'wrong_lot', count: 3, ordersAffected: 2 });
        expect(out.byPicker).toHaveLength(2);
        expect(out.daily.map((d) => d.date)).toEqual(['2026-12-15', '2026-12-16']);

        const csv = buildManifestOutcomesCsv(out);
        expect(csv).toContain('Order #,Buyer');
        expect(csv).toContain('Proper-5718');
        expect(csv).toContain('0002077929');
        expect(formatDuration(300)).toBe('5m');
        expect(formatDuration(365)).toBe('6m 5s');
    });

    it('returns migrationPending empty analytics when migration 071 has not run', async () => {
        sqlResponder = () => {
            const e = new Error('relation "manifest_sessions" does not exist') as Error & { code: string };
            e.code = '42P01';
            throw e;
        };
        const res = (await analyticsHandler(
            { httpMethod: 'GET', headers: AUTH_HEADERS, queryStringParameters: { days: '30' } } as Parameters<typeof analyticsHandler>[0],
            {} as Parameters<typeof analyticsHandler>[1],
        )) as { statusCode: number; body: string };
        expect(res.statusCode).toBe(200);
        const parsed = JSON.parse(res.body);
        expect(parsed.migrationPending).toBe(true);
        expect(parsed.summary.ordersTotal).toBe(0);
    });

    it('excludes sample orders by default and includes them when requested', async () => {
        await analyticsHandler(
            { httpMethod: 'GET', headers: AUTH_HEADERS, queryStringParameters: { days: '14' } } as Parameters<typeof analyticsHandler>[0],
            {} as Parameters<typeof analyticsHandler>[1],
        );
        expect(sqlCalls[0].text).toContain('AND NOT s.is_sample');

        sqlCalls.length = 0;
        await analyticsHandler(
            { httpMethod: 'GET', headers: AUTH_HEADERS, queryStringParameters: { days: '14', includeSamples: 'true' } } as Parameters<typeof analyticsHandler>[0],
            {} as Parameters<typeof analyticsHandler>[1],
        );
        expect(sqlCalls[0].text).not.toContain('AND NOT s.is_sample');
    });
});
