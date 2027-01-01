import { sql } from './db';
import type { Role } from './auth';
import { bugScreenshotUrl } from './photoUrls';
import {
    BUG_APP_STATE_MAX_CHARS, BUG_DESCRIPTION_MAX, BUG_ERROR_MESSAGE_MAX, BUG_EXPECTED_MAX, BUG_RECENT_ERRORS_MAX, BUG_SEVERITIES, BUG_STATUSES,
    bugReference,
    type BugReportContext, type BugReportSummary, type BugSeverity, type BugSource, type BugStatus, type ClientErrorEntry,
} from '../../../shared/bugReports';

/**
 * In-app bug reports (migration 078): the validation rules for a submission,
 * the only SQL that touches bug_reports / bug_report_screenshots, and the
 * notification email body. Parsing and rendering are pure so they test
 * without a database.
 */

export const SCREENSHOT_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Client downsizes to ≤ 1600 px / ~900 KB JPEG; this is the backstop (binary bytes). */
export const MAX_SCREENSHOT_BYTES = 1_200_000;
export const MAX_SCREENSHOT_EDGE = 2000;

const VIEW_MAX = 64;
const URL_MAX = 2000;
const VERSION_MAX = 80;
const USER_AGENT_MAX = 500;
const VIEWPORT_MAX = 40;

/** Who may read and triage a company's reports in Settings → Bug reports. */
export const canManageBugReports = (role: Role): boolean => role === 'admin';

export type ScreenshotOrigin = 'auto' | 'upload';

export interface ParsedScreenshot {
    mediaType: string;
    data: Buffer;
    width: number | null;
    height: number | null;
    origin: ScreenshotOrigin;
}

export interface ParsedBugReport {
    description: string;
    expected: string | null;
    severity: BugSeverity;
    source: BugSource;
    context: {
        currentView: string | null;
        pageUrl: string | null;
        appVersion: string | null;
        userAgent: string | null;
        viewport: string | null;
        recentErrors: ClientErrorEntry[];
        appState: Record<string, unknown> | null;
    };
    screenshot: ParsedScreenshot | null;
}

export type ParsedBugReportResult =
    | { ok: true; report: ParsedBugReport }
    | { ok: false; status: 400 | 413; error: string };

/** Free text: trimmed, capped, CR/LF kept; empty → null. */
function cleanText(value: unknown, max: number): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.replace(/\r\n?/g, '\n').trim();
    return trimmed ? trimmed.slice(0, max) : null;
}

/** One-line metadata: whitespace collapsed, capped; empty → null. */
function cleanLine(value: unknown, max: number): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.replace(/\s+/g, ' ').trim();
    return trimmed ? trimmed.slice(0, max) : null;
}

function decodeBase64(value: unknown): Buffer | null {
    if (typeof value !== 'string') return null;
    const raw = value.startsWith('data:') && value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
    if (!/^[A-Za-z0-9+/=\s]*$/.test(raw)) return null;
    return Buffer.from(raw, 'base64');
}

function positiveInt(v: unknown): number | null {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isInteger(n) && n > 0 && n < 20_000 ? n : null;
}

const ERROR_KINDS = new Set<ClientErrorEntry['kind']>(['console', 'error', 'unhandledrejection', 'api']);

/** Keeps the newest BUG_RECENT_ERRORS_MAX well-formed entries; anything odd is dropped, never refused. */
export function sanitizeRecentErrors(value: unknown): ClientErrorEntry[] {
    if (!Array.isArray(value)) return [];
    const out: ClientErrorEntry[] = [];
    // Look at a bounded tail, drop junk, then keep the newest BUG_RECENT_ERRORS_MAX that survived.
    for (const raw of value.slice(-BUG_RECENT_ERRORS_MAX * 10)) {
        if (!raw || typeof raw !== 'object') continue;
        const e = raw as Record<string, unknown>;
        const message = cleanLine(e.message, BUG_ERROR_MESSAGE_MAX);
        if (!message) continue;
        const kind = typeof e.kind === 'string' && ERROR_KINDS.has(e.kind as ClientErrorEntry['kind']) ? (e.kind as ClientErrorEntry['kind']) : 'console';
        const at = typeof e.at === 'string' && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : new Date(0).toISOString();
        const entry: ClientErrorEntry = { at, kind, message };
        const url = cleanLine(e.url, URL_MAX);
        if (url) entry.url = url;
        if (typeof e.status === 'number' && Number.isInteger(e.status) && e.status >= 0 && e.status < 1000) entry.status = e.status;
        out.push(entry);
    }
    return out.slice(-BUG_RECENT_ERRORS_MAX);
}

/**
 * The client's state snapshot: a plain object, kept only when it serialises
 * under BUG_APP_STATE_MAX_CHARS; otherwise a marker so the report still files.
 */
export function sanitizeAppState(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    let json: string;
    try {
        json = JSON.stringify(value);
    } catch {
        return null;
    }
    if (json === undefined || json === '{}') return null;
    if (json.length > BUG_APP_STATE_MAX_CHARS) return { truncated: true, keys: Object.keys(value as object).slice(0, 50), chars: json.length };
    return JSON.parse(json) as Record<string, unknown>;
}

function parseContext(value: unknown): ParsedBugReport['context'] {
    const c = (value && typeof value === 'object' ? value : {}) as BugReportContext & Record<string, unknown>;
    return {
        currentView: cleanLine(c.currentView, VIEW_MAX),
        pageUrl: cleanLine(c.pageUrl, URL_MAX),
        appVersion: cleanLine(c.appVersion, VERSION_MAX),
        userAgent: cleanLine(c.userAgent, USER_AGENT_MAX),
        viewport: cleanLine(c.viewport, VIEWPORT_MAX),
        recentErrors: sanitizeRecentErrors(c.recentErrors),
        appState: sanitizeAppState(c.appState),
    };
}

/** Validate a POST body for report-bug. Who filed it comes from the auth context, never from here. */
export function parseBugReport(body: unknown): ParsedBugReportResult {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

    const description = cleanText(b.description, BUG_DESCRIPTION_MAX);
    if (!description) return { ok: false, status: 400, error: 'Tell us what happened (description is required).' };

    const severity = typeof b.severity === 'string' ? b.severity : '';
    if (!(BUG_SEVERITIES as readonly string[]).includes(severity)) {
        return { ok: false, status: 400, error: `severity must be one of: ${BUG_SEVERITIES.join(', ')}` };
    }

    const source: BugSource = b.source === 'ai' ? 'ai' : 'form';

    let screenshot: ParsedScreenshot | null = null;
    if (b.screenshot !== undefined && b.screenshot !== null) {
        const s = (b.screenshot && typeof b.screenshot === 'object' ? b.screenshot : {}) as Record<string, unknown>;
        const mediaType = typeof s.mediaType === 'string' ? s.mediaType.toLowerCase() : '';
        if (!SCREENSHOT_MEDIA_TYPES.has(mediaType)) {
            return { ok: false, status: 400, error: `Unsupported screenshot type. Use one of: ${[...SCREENSHOT_MEDIA_TYPES].join(', ')}` };
        }
        const data = decodeBase64(s.data);
        if (!data || data.length === 0) return { ok: false, status: 400, error: 'screenshot.data (base64 image bytes) is required.' };
        if (data.length > MAX_SCREENSHOT_BYTES) {
            return { ok: false, status: 413, error: `Screenshot is too large (${Math.round(data.length / 1024)} KB). Limit is ${Math.round(MAX_SCREENSHOT_BYTES / 1024)} KB after resizing.` };
        }
        const width = positiveInt(s.width);
        const height = positiveInt(s.height);
        if ((width && width > MAX_SCREENSHOT_EDGE) || (height && height > MAX_SCREENSHOT_EDGE)) {
            return { ok: false, status: 400, error: `Screenshot must be at most ${MAX_SCREENSHOT_EDGE} px on its longest side.` };
        }
        screenshot = { mediaType, data, width, height, origin: s.origin === 'auto' ? 'auto' : 'upload' };
    }

    return {
        ok: true,
        report: {
            description,
            expected: cleanText(b.expected, BUG_EXPECTED_MAX),
            severity: severity as BugSeverity,
            source,
            context: parseContext(b.context),
            screenshot,
        },
    };
}

export function parseBugStatus(value: unknown): BugStatus | null {
    return typeof value === 'string' && (BUG_STATUSES as readonly string[]).includes(value) ? (value as BugStatus) : null;
}

// ── Store ───────────────────────────────────────────────────────────────────

export interface Reporter {
    userId: string;
    companyId: string;
    role: Role;
    email: string | null;
}

export interface InsertedBugReport {
    id: string;
    reference: string;
    createdAt: string;
}

export async function insertBugReport(reporter: Reporter, report: ParsedBugReport): Promise<InsertedBugReport> {
    const { rows } = await sql`
        INSERT INTO bug_reports (
            company_id, user_id, user_email, user_role, severity, description, expected, source,
            current_view, page_url, app_version, user_agent, viewport, recent_errors, app_state
        ) VALUES (
            ${reporter.companyId}, ${reporter.userId}::uuid, ${reporter.email}, ${reporter.role},
            ${report.severity}, ${report.description}, ${report.expected}, ${report.source},
            ${report.context.currentView}, ${report.context.pageUrl}, ${report.context.appVersion},
            ${report.context.userAgent}, ${report.context.viewport}, ${JSON.stringify(report.context.recentErrors)}::jsonb,
            ${report.context.appState === null ? null : JSON.stringify(report.context.appState)}::jsonb
        )
        RETURNING id, created_at
    `;
    const id = String(rows[0].id);
    return { id, reference: bugReference(id), createdAt: new Date(rows[0].created_at as string).toISOString() };
}

export async function putBugScreenshot(companyId: string, reportId: string, shot: ParsedScreenshot): Promise<void> {
    await sql`
        INSERT INTO bug_report_screenshots (report_id, company_id, media_type, width, height, byte_size, data, origin)
        VALUES (
            ${reportId}::uuid, ${companyId}, ${shot.mediaType}, ${shot.width}, ${shot.height}, ${shot.data.length},
            decode(${shot.data.toString('hex')}, 'hex'), ${shot.origin}
        )
        ON CONFLICT (report_id) DO UPDATE SET
            media_type = EXCLUDED.media_type, width = EXCLUDED.width, height = EXCLUDED.height,
            byte_size = EXCLUDED.byte_size, data = EXCLUDED.data, origin = EXCLUDED.origin
    `;
}

export async function recordNotifyOutcome(reportId: string, status: 'sent' | 'failed' | 'skipped', error: string | null): Promise<void> {
    await sql`
        UPDATE bug_reports SET notify_status = ${status}, notify_error = ${error}, updated_at = NOW()
        WHERE id = ${reportId}::uuid
    `;
}

/** Bytes of a report's screenshot. The company is on the row, since the signed link carries no token. */
export async function getBugScreenshotBytes(reportId: string): Promise<{ mediaType: string; data: Buffer } | null> {
    const { rows } = await sql`
        SELECT media_type, encode(data, 'base64') AS b64
        FROM bug_report_screenshots WHERE report_id = ${reportId}::uuid
    `;
    const row = rows[0];
    if (!row) return null;
    return { mediaType: String(row.media_type), data: Buffer.from(String(row.b64), 'base64') };
}

interface BugReportRow {
    id: string;
    created_at: string;
    severity: BugSeverity;
    status: BugStatus;
    source: BugSource;
    description: string;
    expected: string | null;
    user_id: string | null;
    user_email: string | null;
    user_role: string | null;
    current_view: string | null;
    page_url: string | null;
    app_version: string | null;
    user_agent: string | null;
    viewport: string | null;
    recent_errors: unknown;
    app_state: unknown;
    screenshot_origin: ScreenshotOrigin | null;
    notify_status: string | null;
}

function toSummary(row: BugReportRow): BugReportSummary {
    const id = String(row.id);
    return {
        id,
        reference: bugReference(id),
        createdAt: new Date(row.created_at).toISOString(),
        severity: row.severity,
        status: row.status,
        source: row.source,
        description: row.description,
        expected: row.expected,
        reporter: { userId: row.user_id, email: row.user_email, role: row.user_role },
        currentView: row.current_view,
        pageUrl: row.page_url,
        appVersion: row.app_version,
        userAgent: row.user_agent,
        viewport: row.viewport,
        recentErrors: sanitizeRecentErrors(row.recent_errors),
        appState: sanitizeAppState(row.app_state),
        screenshotUrl: row.screenshot_origin ? bugScreenshotUrl(id) : null,
        screenshotOrigin: row.screenshot_origin ?? null,
        notifyStatus: row.notify_status,
    };
}

const LIST_LIMIT = 200;

/** Newest first; `status` narrows, omitted returns everything. */
export async function listBugReports(companyId: string, status: BugStatus | null): Promise<BugReportSummary[]> {
    const { rows } = await sql`
        SELECT r.id, r.created_at, r.severity, r.status, r.source, r.description, r.expected,
               r.user_id, r.user_email, r.user_role, r.current_view, r.page_url, r.app_version, r.user_agent, r.viewport,
               r.recent_errors, r.app_state, r.notify_status,
               s.origin AS screenshot_origin
        FROM bug_reports r
        LEFT JOIN bug_report_screenshots s ON s.report_id = r.id
        WHERE r.company_id = ${companyId}
          AND (${status}::text IS NULL OR r.status = ${status})
        ORDER BY r.created_at DESC
        LIMIT ${LIST_LIMIT}
    `;
    return (rows as unknown as BugReportRow[]).map(toSummary);
}

export async function setBugReportStatus(companyId: string, reportId: string, status: BugStatus): Promise<BugReportSummary | null> {
    const { rows } = await sql`
        UPDATE bug_reports SET status = ${status}, updated_at = NOW()
        WHERE id = ${reportId}::uuid AND company_id = ${companyId}
        RETURNING id
    `;
    if (!rows[0]) return null;
    const list = await listBugReports(companyId, null);
    return list.find(r => r.id === reportId) ?? null;
}

// ── Notification email ──────────────────────────────────────────────────────

export const DEFAULT_BUG_REPORT_NOTIFY_EMAIL = 'will@neurocann.app';

/** Where new reports are mailed: BUG_REPORT_NOTIFY_EMAIL, else Will. Empty string disables it. */
export function bugReportNotifyEmail(env: NodeJS.ProcessEnv = process.env): string | null {
    if (env.BUG_REPORT_NOTIFY_EMAIL === undefined) return DEFAULT_BUG_REPORT_NOTIFY_EMAIL;
    const v = env.BUG_REPORT_NOTIFY_EMAIL.trim();
    return v ? v : null;
}

export interface BugReportEmailInput {
    reference: string;
    createdAt: string;
    severity: BugSeverity;
    source: BugSource;
    description: string;
    expected: string | null;
    reporter: { email: string | null; role: string; userId: string; companyId: string; companyName: string | null };
    context: ParsedBugReport['context'];
    screenshot: ScreenshotOrigin | null;
    /** Deep link into Settings → Bug reports for this report. */
    link: string;
}

const SEVERITY_WORD: Record<BugSeverity, string> = { blocking: 'BLOCKING', annoying: 'Annoying', idea: 'Idea' };

function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const screenshotWord = (origin: ScreenshotOrigin | null) =>
    origin === 'auto' ? 'attached (captured from the page)' : origin === 'upload' ? 'attached (picked by the reporter)' : 'none';

/** Subject, plain text and HTML for the notification. Pure. */
export function renderBugReportEmail(r: BugReportEmailInput): { subject: string; text: string; html: string } {
    const company = r.reporter.companyName || r.reporter.companyId;
    const who = r.reporter.email || r.reporter.userId;
    const firstLine = r.description.split('\n')[0].slice(0, 70);
    const subject = `[${SEVERITY_WORD[r.severity]}] ${r.reference} · ${company}: ${firstLine}`;

    const errors = r.context.recentErrors;
    const errorLines = errors.length
        ? errors.map(e => `  ${e.at}  ${e.kind}${e.status !== undefined ? ` ${e.status}` : ''}  ${e.message}${e.url ? `  (${e.url})` : ''}`)
        : ['  (none captured)'];

    const text = [
        `${r.reference} — ${SEVERITY_WORD[r.severity]} — ${company}`,
        '',
        `From: ${who} (${r.reporter.role}) via ${r.source === 'ai' ? 'AI chat' : 'Report a bug'}`,
        `Filed: ${r.createdAt}`,
        `Open: ${r.link}`,
        '',
        'What happened:',
        r.description,
        '',
        ...(r.expected ? ['What they expected:', r.expected, ''] : []),
        'Context:',
        `  View: ${r.context.currentView ?? '-'}`,
        `  URL: ${r.context.pageUrl ?? '-'}`,
        `  Build: ${r.context.appVersion ?? '-'}`,
        `  Viewport: ${r.context.viewport ?? '-'}`,
        `  Browser: ${r.context.userAgent ?? '-'}`,
        `  Company: ${company} (${r.reporter.companyId})`,
        `  User id: ${r.reporter.userId}`,
        `  Screenshot: ${screenshotWord(r.screenshot)}`,
        '',
        `Recent errors (${errors.length}):`,
        ...errorLines,
        ...(r.context.appState ? ['', 'App state:', JSON.stringify(r.context.appState, null, 2)] : []),
    ].join('\n');

    const pre = (s: string) => `<pre style="margin:0 0 16px;white-space:pre-wrap;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f7f9;border:1px solid #e5e7eb;border-radius:8px;padding:12px;">${esc(s)}</pre>`;
    const row = (k: string, v: string) => `<tr><td style="padding:3px 12px 3px 0;color:#6b7280;white-space:nowrap;vertical-align:top;">${esc(k)}</td><td style="padding:3px 0;word-break:break-all;">${esc(v)}</td></tr>`;
    const html = `<!doctype html><html><body style="margin:0;padding:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;font-size:14px;">
<h2 style="margin:0 0 4px;font-size:18px;">${esc(r.reference)} <span style="color:${r.severity === 'blocking' ? '#b91c1c' : r.severity === 'annoying' ? '#b45309' : '#2563eb'};">${esc(SEVERITY_WORD[r.severity])}</span> · ${esc(company)}</h2>
<p style="margin:0 0 14px;color:#6b7280;">From ${esc(who)} (${esc(r.reporter.role)}) via ${r.source === 'ai' ? 'AI chat' : 'Report a bug'} · ${esc(r.createdAt)} · <a href="${esc(r.link)}" style="color:#3BB570;">Open in NeuroCann</a></p>
<p style="margin:0 0 6px;font-weight:700;">What happened</p>${pre(r.description)}
${r.expected ? `<p style="margin:0 0 6px;font-weight:700;">What they expected</p>${pre(r.expected)}` : ''}
<p style="margin:0 0 6px;font-weight:700;">Context</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="font-size:13px;margin-bottom:16px;">
${row('View', r.context.currentView ?? '-')}${row('URL', r.context.pageUrl ?? '-')}${row('Build', r.context.appVersion ?? '-')}${row('Viewport', r.context.viewport ?? '-')}${row('Browser', r.context.userAgent ?? '-')}${row('Company', `${company} (${r.reporter.companyId})`)}${row('User id', r.reporter.userId)}${row('Screenshot', screenshotWord(r.screenshot))}
</table>
<p style="margin:0 0 6px;font-weight:700;">Recent errors (${errors.length})</p>${pre(errorLines.join('\n'))}
${r.context.appState ? `<p style="margin:0 0 6px;font-weight:700;">App state</p>${pre(JSON.stringify(r.context.appState, null, 2))}` : ''}
</body></html>`;

    return { subject, text, html };
}
