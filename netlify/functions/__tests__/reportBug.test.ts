/**
 * In-app bug reports (report-bug + bug-report-screenshot):
 *   - parseBugReport: required description, severity enum, text caps, screenshot caps,
 *     recent-error sanitising (newest 20, odd entries dropped)
 *   - renderBugReportEmail: subject, body, escaping
 *   - bugReportNotifyEmail: default, override, empty disables
 *   - POST files the report for the signed-in company/user, stores the screenshot,
 *     mails it (stubbed SendGrid) and records the outcome; a failed email never fails the POST
 *   - GET / PATCH are admin-only and company-scoped
 *   - 503 before migration 078
 *   - bug-report-screenshot serves bytes for a signed link and refuses forged ones
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/reportBug.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = { text: string; values: unknown[] };
let calls: Call[] = [];
let responders: Array<{ match: RegExp; rows?: Record<string, unknown>[]; throws?: { code: string } }> = [];
vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        calls.push({ text, values });
        for (const r of responders) {
            if (!r.match.test(text)) continue;
            if (r.throws) throw Object.assign(new Error(`pg ${r.throws.code}`), r.throws);
            return { rows: r.rows ?? [] };
        }
        return { rows: [] };
    },
    pool: {},
}));

const auth = { context: null as Record<string, unknown> | null };
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: async () => auth.context };
});

const mail = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../utils/email', () => ({ sendBugReportEmail: mail.send }));

import { handler as reportHandler } from '../report-bug';
import { handler as screenshotHandler } from '../bug-report-screenshot';
import { parseBugReport, sanitizeRecentErrors, sanitizeAppState, renderBugReportEmail, bugReportNotifyEmail, canManageBugReports } from '../utils/bugReports';
import { bugScreenshotUrl, signBugScreenshot, resetPhotoUrlSecret } from '../utils/photoUrls';
import { bugReference } from '../../../shared/bugReports';

const USER_ID = '00000000-0000-4000-8000-00000000000a';
const REPORT_ID = '3f9a2c1d-1111-4222-8333-444455556666';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const call = async (h: unknown, req: Record<string, unknown>) =>
    (h as (e: unknown, c: unknown) => Promise<{ statusCode: number; headers?: Record<string, string>; body: string; isBase64Encoded?: boolean }>)(
        { headers: { authorization: 'Bearer x' }, queryStringParameters: null, body: null, ...req },
        {},
    );

const technician = () => ({ userId: USER_ID, companyId: 'c1', role: 'technician', departments: ['cultivation'] });
const admin = () => ({ userId: USER_ID, companyId: 'c1', role: 'admin', departments: [] });

const reporterRow = { match: /SELECT u\.email, c\.name AS company_name/, rows: [{ email: 'holland@cherry.example', company_name: 'Cherry Cannabis' }] };
const insertRow = { match: /INSERT INTO bug_reports/, rows: [{ id: REPORT_ID, created_at: '2026-12-31T15:00:00.000Z' }] };
const listRow = (over: Record<string, unknown> = {}) => ({
    match: /FROM bug_reports r LEFT JOIN bug_report_screenshots s ON s\.report_id = r\.id WHERE r\.company_id = \?/,
    rows: [{
        id: REPORT_ID, created_at: '2026-12-31T15:00:00.000Z', severity: 'blocking', status: 'open', source: 'form',
        description: 'Save does nothing', expected: null, user_id: USER_ID, user_email: 'holland@cherry.example', user_role: 'admin',
        current_view: 'harvests', page_url: 'https://app/x', app_version: 'abc123 (production)', user_agent: 'UA', viewport: '390x844',
        recent_errors: [{ at: '2026-12-31T14:59:00.000Z', kind: 'api', message: '500 update-harvest', status: 500 }],
        app_state: { activeLicenseId: 'lic-1', currentView: 'harvests' },
        screenshot_origin: 'auto', notify_status: 'sent', ...over,
    }],
});

const validBody = () => ({
    description: '  Tapped Save on the harvest and nothing happened.\r\n  ',
    expected: 'The harvest to save',
    severity: 'blocking',
    context: {
        currentView: 'harvests', pageUrl: 'https://app.example/', appVersion: 'abc123 (production)', userAgent: 'Mozilla/5.0', viewport: '390x844',
        recentErrors: [{ at: '2026-12-31T14:59:00.000Z', kind: 'api', message: '500 update-harvest', url: '/.netlify/functions/update-harvest', status: 500 }],
        appState: { activeLicenseId: 'lic-1', sessionId: null, activeEntryIds: ['e1'] },
    },
});

beforeEach(() => {
    calls = [];
    responders = [];
    auth.context = technician();
    mail.send.mockReset();
    mail.send.mockResolvedValue({ success: true });
    delete process.env.BUG_REPORT_NOTIFY_EMAIL;
    process.env.PHOTO_URL_SECRET = 'test-secret';
    process.env.URL = 'https://app.neurocann.test';
    resetPhotoUrlSecret();
});

describe('parseBugReport', () => {
    it('requires a description and a known severity, trims and normalises line endings', () => {
        expect(parseBugReport({})).toMatchObject({ ok: false, status: 400 });
        expect(parseBugReport({ description: '   ', severity: 'blocking' })).toMatchObject({ ok: false, status: 400 });
        expect(parseBugReport({ description: 'x', severity: 'urgent' })).toMatchObject({ ok: false, status: 400 });
        const r = parseBugReport(validBody());
        expect(r.ok && r.report).toMatchObject({
            description: 'Tapped Save on the harvest and nothing happened.',
            expected: 'The harvest to save',
            severity: 'blocking',
            source: 'form',
            context: {
                currentView: 'harvests', viewport: '390x844',
                recentErrors: [{ kind: 'api', status: 500, url: '/.netlify/functions/update-harvest' }],
                appState: { activeLicenseId: 'lic-1', sessionId: null, activeEntryIds: ['e1'] },
            },
            screenshot: null,
        });
    });

    it('keeps a small app-state snapshot, drops non-objects and marks an oversized one', () => {
        expect(sanitizeAppState(null)).toBeNull();
        expect(sanitizeAppState('x')).toBeNull();
        expect(sanitizeAppState([1])).toBeNull();
        expect(sanitizeAppState({})).toBeNull();
        expect(sanitizeAppState({ a: 1, b: undefined })).toEqual({ a: 1 });
        const big = sanitizeAppState({ blob: 'x'.repeat(9000), k: 1 });
        expect(big).toMatchObject({ truncated: true, keys: ['blob', 'k'] });
    });

    it('caps long text and treats an empty expected as null; only "ai" is another source', () => {
        const r = parseBugReport({ description: 'y'.repeat(5000), expected: '  ', severity: 'idea', source: 'ai' });
        expect(r.ok && r.report.description.length).toBe(4000);
        expect(r.ok && r.report.expected).toBeNull();
        expect(r.ok && r.report.source).toBe('ai');
        const r2 = parseBugReport({ description: 'z', severity: 'idea', source: 'webhook' });
        expect(r2.ok && r2.report.source).toBe('form');
    });

    it('validates the screenshot: type, bytes, size, edge', () => {
        const base = { description: 'd', severity: 'annoying' };
        expect(parseBugReport({ ...base, screenshot: { mediaType: 'image/gif', data: 'AAAA' } })).toMatchObject({ ok: false, status: 400 });
        expect(parseBugReport({ ...base, screenshot: { mediaType: 'image/png', data: '' } })).toMatchObject({ ok: false, status: 400 });
        expect(parseBugReport({ ...base, screenshot: { mediaType: 'image/png', data: '***' } })).toMatchObject({ ok: false, status: 400 });
        const huge = Buffer.alloc(1_200_001, 1).toString('base64');
        expect(parseBugReport({ ...base, screenshot: { mediaType: 'image/jpeg', data: huge } })).toMatchObject({ ok: false, status: 413 });
        expect(parseBugReport({ ...base, screenshot: { mediaType: 'image/jpeg', data: JPEG.toString('base64'), width: 4000 } })).toMatchObject({ ok: false, status: 400 });
        const ok = parseBugReport({ ...base, screenshot: { mediaType: 'IMAGE/PNG', data: `data:image/png;base64,${JPEG.toString('base64')}`, width: 1600, height: 900 } });
        expect(ok.ok && ok.report.screenshot).toEqual({ mediaType: 'image/png', data: JPEG, width: 1600, height: 900, origin: 'upload' });
        const auto = parseBugReport({ ...base, screenshot: { mediaType: 'image/jpeg', data: JPEG.toString('base64'), origin: 'auto' } });
        expect(auto.ok && auto.report.screenshot?.origin).toBe('auto');
        expect(parseBugReport({ ...base, screenshot: null }).ok).toBe(true);
    });

    it('keeps the newest 20 well-formed recent errors and drops junk without refusing', () => {
        const many = Array.from({ length: 30 }, (_, i) => ({ at: '2026-01-01T00:00:00Z', kind: 'console', message: `e${i}` }));
        const out = sanitizeRecentErrors([...many, 'junk', { kind: 'api' }, { message: 'no kind', status: 2000, url: 42 }, { at: 'bogus', kind: 'alien', message: 'm' }]);
        expect(out).toHaveLength(20);
        expect(out[0].message).toBe('e12');
        expect(out[17].message).toBe('e29');
        expect(out[18]).toEqual({ at: '1970-01-01T00:00:00.000Z', kind: 'console', message: 'no kind' });
        expect(out[19]).toEqual({ at: '1970-01-01T00:00:00.000Z', kind: 'console', message: 'm' });
        expect(sanitizeRecentErrors('nope')).toEqual([]);
        expect(sanitizeRecentErrors([{ at: '2026-01-01T00:00:00Z', kind: 'error', message: 'x'.repeat(900) }])[0].message).toHaveLength(500);
    });
});

describe('notification email', () => {
    it('defaults to Will, honours the override and an empty value disables it', () => {
        expect(bugReportNotifyEmail({})).toBe('will@neurocann.app');
        expect(bugReportNotifyEmail({ BUG_REPORT_NOTIFY_EMAIL: ' ops@neurocann.app ' })).toBe('ops@neurocann.app');
        expect(bugReportNotifyEmail({ BUG_REPORT_NOTIFY_EMAIL: '' })).toBeNull();
    });

    it('renders subject, context and recent errors, escaping HTML', () => {
        const parsed = parseBugReport({ ...validBody(), description: 'Save <b>broke</b> & died' });
        if (!parsed.ok) throw new Error('parse failed');
        const out = renderBugReportEmail({
            reference: 'BR-3F9A2C1D', createdAt: '2026-12-31T15:00:00.000Z', severity: 'blocking', source: 'form',
            description: parsed.report.description, expected: parsed.report.expected,
            reporter: { email: 'holland@cherry.example', role: 'admin', userId: USER_ID, companyId: 'c1', companyName: 'Cherry Cannabis' },
            context: parsed.report.context, screenshot: 'auto', link: 'https://app/settings?section=bug-reports&report=x',
        });
        expect(out.subject).toBe('[BLOCKING] BR-3F9A2C1D · Cherry Cannabis: Save <b>broke</b> & died');
        expect(out.text).toContain('From: holland@cherry.example (admin) via Report a bug');
        expect(out.text).toContain('View: harvests');
        expect(out.text).toContain('500 update-harvest');
        expect(out.text).toContain('Screenshot: attached (captured from the page)');
        expect(out.text).toContain('"activeLicenseId": "lic-1"');
        expect(out.html).toContain('App state');
        expect(out.html).toContain('Save &lt;b&gt;broke&lt;/b&gt; &amp; died');
        expect(out.html).not.toContain('<b>broke</b>');
        expect(out.html).toContain('href="https://app/settings?section=bug-reports&amp;report=x"');
    });

    it('only admins manage reports', () => {
        expect(canManageBugReports('admin')).toBe(true);
        expect(canManageBugReports('director')).toBe(false);
        expect(canManageBugReports('technician')).toBe(false);
    });
});

describe('report-bug POST', () => {
    it('requires a signed-in user and valid JSON', async () => {
        auth.context = null;
        expect((await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify(validBody()) })).statusCode).toBe(401);
        auth.context = technician();
        expect((await call(reportHandler, { httpMethod: 'POST', body: '{nope' })).statusCode).toBe(400);
        expect((await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify({ severity: 'idea' }) })).statusCode).toBe(400);
        expect(calls).toHaveLength(0);
    });

    it('files the report for the token holder, stores the screenshot, mails Will and records the outcome', async () => {
        responders = [reporterRow, insertRow];
        const body = { ...validBody(), screenshot: { mediaType: 'image/png', data: JPEG.toString('base64'), width: 800, height: 600, origin: 'auto' }, userId: 'spoof', companyId: 'spoof' };
        const res = await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify(body) });
        expect(res.statusCode).toBe(201);
        expect(JSON.parse(res.body).report).toEqual({ id: REPORT_ID, reference: 'BR-3F9A2C1D', createdAt: '2026-12-31T15:00:00.000Z' });

        const insert = calls.find(c => /INSERT INTO bug_reports/.test(c.text))!;
        expect(insert.values.slice(0, 8)).toEqual(['c1', USER_ID, 'holland@cherry.example', 'technician', 'blocking', 'Tapped Save on the harvest and nothing happened.', 'The harvest to save', 'form']);
        expect(insert.values.slice(8, 13)).toEqual(['harvests', 'https://app.example/', 'abc123 (production)', 'Mozilla/5.0', '390x844']);
        expect(JSON.parse(insert.values[13] as string)).toHaveLength(1);
        expect(JSON.parse(insert.values[14] as string)).toEqual({ activeLicenseId: 'lic-1', sessionId: null, activeEntryIds: ['e1'] });

        const shot = calls.find(c => /INSERT INTO bug_report_screenshots/.test(c.text))!;
        expect(shot.values).toEqual([REPORT_ID, 'c1', 'image/png', 800, 600, JPEG.length, JPEG.toString('hex'), 'auto']);

        expect(mail.send).toHaveBeenCalledTimes(1);
        const sent = mail.send.mock.calls[0][0];
        expect(sent.to).toBe('will@neurocann.app');
        expect(sent.replyTo).toBe('holland@cherry.example');
        expect(sent.subject).toContain('BR-3F9A2C1D · Cherry Cannabis');
        expect(sent.text).toContain(`https://app.neurocann.test/settings?section=bug-reports&report=${REPORT_ID}`);
        expect(sent.text).toContain('Screenshot: attached (captured from the page)');
        expect(sent.screenshot).toMatchObject({ filename: 'BR-3F9A2C1D.png', mediaType: 'image/png' });

        const outcome = calls.find(c => /UPDATE bug_reports SET notify_status/.test(c.text))!;
        expect(outcome.values).toEqual(['sent', null, REPORT_ID]);
    });

    it('honours BUG_REPORT_NOTIFY_EMAIL, and an empty value skips the email', async () => {
        responders = [reporterRow, insertRow];
        process.env.BUG_REPORT_NOTIFY_EMAIL = 'ops@neurocann.app';
        await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify(validBody()) });
        expect(mail.send.mock.calls[0][0].to).toBe('ops@neurocann.app');
        expect(mail.send.mock.calls[0][0].screenshot).toBeNull();

        calls = [];
        mail.send.mockClear();
        process.env.BUG_REPORT_NOTIFY_EMAIL = '';
        const res = await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify(validBody()) });
        expect(res.statusCode).toBe(201);
        expect(mail.send).not.toHaveBeenCalled();
        expect(calls.find(c => /notify_status/.test(c.text))!.values[0]).toBe('skipped');
    });

    it('still answers 201 when the email fails, recording the error', async () => {
        responders = [reporterRow, insertRow];
        mail.send.mockResolvedValue({ success: false, error: 'Forbidden: sender not verified' });
        const res = await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify(validBody()) });
        expect(res.statusCode).toBe(201);
        expect(calls.find(c => /notify_status/.test(c.text))!.values).toEqual(['failed', 'Forbidden: sender not verified', REPORT_ID]);
    });

    it('answers 503 before migration 078', async () => {
        responders = [reporterRow, { match: /INSERT INTO bug_reports/, throws: { code: '42P01' } }];
        const res = await call(reportHandler, { httpMethod: 'POST', body: JSON.stringify(validBody()) });
        expect(res.statusCode).toBe(503);
        expect(JSON.parse(res.body).error).toMatch(/078/);
        expect(mail.send).not.toHaveBeenCalled();
    });
});

describe('report-bug GET / PATCH (admin)', () => {
    it('refuses non-admins without touching the database', async () => {
        expect((await call(reportHandler, { httpMethod: 'GET' })).statusCode).toBe(403);
        expect((await call(reportHandler, { httpMethod: 'PATCH', body: JSON.stringify({ id: REPORT_ID, status: 'closed' }) })).statusCode).toBe(403);
        auth.context = { ...technician(), role: 'director' };
        expect((await call(reportHandler, { httpMethod: 'GET' })).statusCode).toBe(403);
        expect(calls).toHaveLength(0);
    });

    it('lists the company’s reports newest first with a signed screenshot URL', async () => {
        auth.context = admin();
        responders = [listRow()];
        const res = await call(reportHandler, { httpMethod: 'GET' });
        expect(res.statusCode).toBe(200);
        const { reports } = JSON.parse(res.body);
        expect(reports).toHaveLength(1);
        expect(reports[0]).toMatchObject({
            id: REPORT_ID, reference: 'BR-3F9A2C1D', severity: 'blocking', status: 'open',
            reporter: { email: 'holland@cherry.example', role: 'admin' }, currentView: 'harvests', notifyStatus: 'sent',
            recentErrors: [{ kind: 'api', status: 500 }],
            appState: { activeLicenseId: 'lic-1', currentView: 'harvests' },
            screenshotOrigin: 'auto',
        });
        expect(reports[0].screenshotUrl).toMatch(/bug-report-screenshot\?id=3f9a2c1d-1111-4222-8333-444455556666&exp=\d+&sig=/);
        const q = calls[0];
        expect(q.text).toMatch(/LEFT JOIN bug_report_screenshots s ON s\.report_id = r\.id/);
        expect(q.text).toMatch(/ORDER BY r\.created_at DESC/);
        expect(q.values).toEqual(['c1', null, null, 200]);
    });

    it('filters by status and rejects an unknown one', async () => {
        auth.context = admin();
        responders = [listRow({ status: 'closed', screenshot_origin: null, app_state: null })];
        const res = await call(reportHandler, { httpMethod: 'GET', queryStringParameters: { status: 'closed' } });
        expect(JSON.parse(res.body).reports[0]).toMatchObject({ status: 'closed', screenshotUrl: null, screenshotOrigin: null, appState: null });
        expect(calls[0].values).toEqual(['c1', 'closed', 'closed', 200]);
        expect((await call(reportHandler, { httpMethod: 'GET', queryStringParameters: { status: 'done' } })).statusCode).toBe(400);
    });

    it('updates a status within the company and 404s elsewhere', async () => {
        auth.context = admin();
        responders = [{ match: /UPDATE bug_reports SET status/, rows: [{ id: REPORT_ID }] }, listRow({ status: 'triaged' })];
        const res = await call(reportHandler, { httpMethod: 'PATCH', body: JSON.stringify({ id: REPORT_ID, status: 'triaged' }) });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).report.status).toBe('triaged');
        const upd = calls.find(c => /UPDATE bug_reports SET status/.test(c.text))!;
        expect(upd.values).toEqual(['triaged', REPORT_ID, 'c1']);

        responders = [];
        expect((await call(reportHandler, { httpMethod: 'PATCH', body: JSON.stringify({ id: REPORT_ID, status: 'closed' }) })).statusCode).toBe(404);
        expect((await call(reportHandler, { httpMethod: 'PATCH', body: JSON.stringify({ id: 'nope', status: 'closed' }) })).statusCode).toBe(400);
        expect((await call(reportHandler, { httpMethod: 'PATCH', body: JSON.stringify({ id: REPORT_ID, status: 'done' }) })).statusCode).toBe(400);
    });
});

describe('bug-report-screenshot GET', () => {
    it('refuses missing, expired and forged links without touching the database', async () => {
        const exp = Date.now() + 1000;
        let res = await call(screenshotHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: REPORT_ID, exp: String(exp) } });
        expect(res.statusCode).toBe(400);
        res = await call(screenshotHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: REPORT_ID, exp: String(exp - 2000), sig: signBugScreenshot(REPORT_ID, exp - 2000) } });
        expect(res.statusCode).toBe(403);
        res = await call(screenshotHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: USER_ID, exp: String(exp), sig: signBugScreenshot(REPORT_ID, exp) } });
        expect(res.statusCode).toBe(403);
        expect(calls).toHaveLength(0);
    });

    it('serves the bytes of a signed link and 404s when there is none', async () => {
        responders = [{ match: /FROM bug_report_screenshots WHERE report_id/, rows: [{ media_type: 'image/png', b64: JPEG.toString('base64') }] }];
        const q = Object.fromEntries(new URLSearchParams(bugScreenshotUrl(REPORT_ID).split('?')[1]));
        const res = await call(screenshotHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q });
        expect(res.statusCode).toBe(200);
        expect(res.headers?.['Content-Type']).toBe('image/png');
        expect(Buffer.from(res.body, 'base64')).toEqual(JPEG);
        responders = [];
        expect((await call(screenshotHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q })).statusCode).toBe(404);
    });
});

describe('bugReference', () => {
    it('is BR- plus the first 8 hex digits of the id', () => {
        expect(bugReference(REPORT_ID)).toBe('BR-3F9A2C1D');
    });
});
