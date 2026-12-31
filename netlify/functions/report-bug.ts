import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, type AuthenticatedContext } from './utils/auth';
import { appBaseUrl } from './utils/billing';
import { sendBugReportEmail } from './utils/email';
import {
    bugReportNotifyEmail, canManageBugReports, insertBugReport, listBugReports, parseBugReport, parseBugStatus,
    putBugScreenshot, recordNotifyOutcome, renderBugReportEmail, setBugReportStatus,
} from './utils/bugReports';

/**
 * In-app bug / feedback reports (migration 078).
 *
 *   POST  BugReportSubmission (shared/bugReports.ts) → 201 { report: BugReportCreated }
 *         Any signed-in member. Who filed it comes from the auth context. The
 *         screenshot (captured from the page when the form opened, or a file
 *         the reporter picked; downsized client-side) is stored with the
 *         report and attached to the notification email, which goes to
 *         BUG_REPORT_NOTIFY_EMAIL (default will@neurocann.app; set it empty
 *         to turn the email off). A failed email never fails the report.
 *   GET   ?status=open|triaged|closed → { reports: BugReportSummary[] }   admin only
 *   PATCH { id, status } → { report }                                       admin only
 *
 * Before the migration has run, every verb answers 503 with a hint.
 */

const isMissingSchema = (err: unknown) => {
    const code = (err as { code?: string } | null)?.code;
    return code === '42703' || code === '42P01';
};

async function reporterDetails(ctx: AuthenticatedContext): Promise<{ email: string | null; companyName: string | null }> {
    try {
        const { rows } = await sql`
            SELECT u.email, c.name AS company_name
            FROM users u JOIN companies c ON c.id = u.company_id
            WHERE u.id = ${ctx.userId}::uuid AND u.company_id = ${ctx.companyId}
        `;
        const row = rows[0];
        return { email: row?.email ? String(row.email) : null, companyName: row?.company_name ? String(row.company_name) : null };
    } catch (err) {
        console.warn('report-bug: could not load reporter details:', err instanceof Error ? err.message : String(err));
        return { email: null, companyName: null };
    }
}

export const handler: Handler = async (event) => {
    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) return json(401, { error: 'Unauthorized' });

        if (event.httpMethod === 'POST') {
            let body: unknown;
            try {
                body = JSON.parse(event.body || '{}');
            } catch {
                return json(400, { error: 'Invalid JSON body.' });
            }
            const parsed = parseBugReport(body);
            if (!parsed.ok) return json(parsed.status, { error: parsed.error });
            const { report } = parsed;

            const details = await reporterDetails(context);
            const created = await insertBugReport({ userId: context.userId, companyId: context.companyId, role: context.role, email: details.email }, report);
            if (report.screenshot) {
                try {
                    await putBugScreenshot(context.companyId, created.id, report.screenshot);
                } catch (err) {
                    // The report is already filed; a lost screenshot is not worth a failed submission.
                    console.error('report-bug: screenshot store failed:', err instanceof Error ? err.message : String(err));
                    report.screenshot = null;
                }
            }

            const to = bugReportNotifyEmail();
            if (!to) {
                await recordNotifyOutcome(created.id, 'skipped', 'BUG_REPORT_NOTIFY_EMAIL is empty');
            } else {
                const link = `${appBaseUrl()}/settings?section=bug-reports&report=${created.id}`;
                const mail = renderBugReportEmail({
                    reference: created.reference,
                    createdAt: created.createdAt,
                    severity: report.severity,
                    source: report.source,
                    description: report.description,
                    expected: report.expected,
                    reporter: { email: details.email, role: context.role, userId: context.userId, companyId: context.companyId, companyName: details.companyName },
                    context: report.context,
                    screenshot: report.screenshot?.origin ?? null,
                    link,
                });
                const ext = report.screenshot?.mediaType === 'image/png' ? 'png' : report.screenshot?.mediaType === 'image/webp' ? 'webp' : 'jpg';
                const sent = await sendBugReportEmail({
                    to,
                    ...mail,
                    replyTo: details.email,
                    screenshot: report.screenshot ? { filename: `${created.reference}.${ext}`, mediaType: report.screenshot.mediaType, data: report.screenshot.data } : null,
                });
                await recordNotifyOutcome(created.id, sent.success ? 'sent' : 'failed', sent.success ? null : (sent.error ?? 'unknown send error'));
            }

            return json(201, { report: created });
        }

        if (event.httpMethod === 'GET') {
            if (!canManageBugReports(context.role)) return json(403, { error: 'Only an admin can view bug reports.' });
            const requested = event.queryStringParameters?.status;
            const status = requested ? parseBugStatus(requested) : null;
            if (requested && !status) return json(400, { error: 'status must be open, triaged or closed.' });
            return json(200, { reports: await listBugReports(context.companyId, status) });
        }

        if (event.httpMethod === 'PATCH') {
            if (!canManageBugReports(context.role)) return json(403, { error: 'Only an admin can update bug reports.' });
            let body: Record<string, unknown>;
            try {
                body = JSON.parse(event.body || '{}');
            } catch {
                return json(400, { error: 'Invalid JSON body.' });
            }
            const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/i.test(body.id) ? body.id : null;
            const status = parseBugStatus(body.status);
            if (!id || !status) return json(400, { error: 'id and status (open, triaged or closed) are required.' });
            const report = await setBugReportStatus(context.companyId, id, status);
            if (!report) return json(404, { error: 'Report not found.' });
            return json(200, { report });
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (isMissingSchema(error)) {
            console.warn('report-bug: bug_reports tables missing (run migration 078):', msg);
            return json(503, { error: 'Bug reporting is not available yet on this server (migration 078 pending).' });
        }
        console.error('Error in report-bug:', msg);
        return json(500, { error: 'Failed to save the report', detail: msg });
    }
};

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
