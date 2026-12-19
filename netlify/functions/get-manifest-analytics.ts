import type { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext } from './utils/auth';
import { jsonResponse as json } from './utils/manifestAuth';
import {
    aggregateManifestAnalytics,
    emptyManifestAnalytics,
    type DbManifestEventCountRow,
    type DbManifestSessionRow,
} from './utils/manifestAnalytics';
import { isMissingTelemetryTable } from './utils/manifestTelemetry';

/**
 * GET /.netlify/functions/get-manifest-analytics?days=30&includeSamples=false
 *
 * Returns manifest picker adoption and outcome metrics for the signed-in
 * company (Reports → Manifest): orders, cases, wholesale value, errors caught
 * before manifesting, median pick speed, per-picker leaderboard, daily series,
 * recent orders, and server-side function call counts.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Unauthorized' });

        const q = event.queryStringParameters ?? {};
        const days = Math.min(365, Math.max(1, parseInt(q.days ?? '30', 10) || 30));
        const includeSamples = q.includeSamples === 'true' || q.includeSamples === '1';

        try {
            const { rows: sessionRows } = includeSamples
                ? await sql`
                    SELECT s.id, s.user_id, u.name AS picker_name, u.email AS picker_email,
                           s.order_number, s.buyer, s.buyer_license, s.source_kind, s.is_sample,
                           s.device_layout, s.status, s.loaded_at, s.first_scan_at, s.last_scan_at,
                           s.completed_at, s.lines_count, s.lines_complete, s.packages_expected,
                           s.packages_scanned, s.units_scanned, s.wholesale_value,
                           s.metrc_checks_count, s.metrc_packages_checked,
                           s.issues_caught_total, s.issues_caught_counts, s.issues_resolved,
                           s.exports_count, s.emails_sent_count, s.validations_count,
                           s.validations_failed_count, s.transfers_submitted_count,
                           s.manifest_numbers, s.updated_at
                      FROM manifest_sessions s
                      LEFT JOIN users u ON u.id = s.user_id
                     WHERE s.company_id = ${ctx.companyId}
                       AND s.loaded_at >= NOW() - (${days}::int * INTERVAL '1 day')
                     ORDER BY s.loaded_at DESC
                     LIMIT 2000
                `
                : await sql`
                    SELECT s.id, s.user_id, u.name AS picker_name, u.email AS picker_email,
                           s.order_number, s.buyer, s.buyer_license, s.source_kind, s.is_sample,
                           s.device_layout, s.status, s.loaded_at, s.first_scan_at, s.last_scan_at,
                           s.completed_at, s.lines_count, s.lines_complete, s.packages_expected,
                           s.packages_scanned, s.units_scanned, s.wholesale_value,
                           s.metrc_checks_count, s.metrc_packages_checked,
                           s.issues_caught_total, s.issues_caught_counts, s.issues_resolved,
                           s.exports_count, s.emails_sent_count, s.validations_count,
                           s.validations_failed_count, s.transfers_submitted_count,
                           s.manifest_numbers, s.updated_at
                      FROM manifest_sessions s
                      LEFT JOIN users u ON u.id = s.user_id
                     WHERE s.company_id = ${ctx.companyId}
                       AND NOT s.is_sample
                       AND s.loaded_at >= NOW() - (${days}::int * INTERVAL '1 day')
                     ORDER BY s.loaded_at DESC
                     LIMIT 2000
                `;

            const { rows: eventRows } = await sql`
                SELECT event_type,
                       COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE NOT ok)::int AS failed,
                       MAX(created_at) AS last_at
                  FROM manifest_events
                 WHERE company_id = ${ctx.companyId}
                   AND created_at >= NOW() - (${days}::int * INTERVAL '1 day')
                 GROUP BY event_type
            `;

            const analytics = aggregateManifestAnalytics(
                sessionRows as unknown as DbManifestSessionRow[],
                eventRows as unknown as DbManifestEventCountRow[],
                { windowDays: days, includeSamples },
            );
            return json(200, analytics);
        } catch (err) {
            if (isMissingTelemetryTable(err)) {
                return json(200, emptyManifestAnalytics(days, includeSamples, true));
            }
            throw err;
        }
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('[get-manifest-analytics] error:', msg);
        return json(500, { error: 'Failed to load manifest analytics', detail: msg });
    }
};
