import {
    computeMedian,
    MANIFEST_ISSUE_CATALOG,
    manifestIssueDef,
    manifestIssueLabel,
    reconciliationIssueCount,
    totalIssueCount,
    type ManifestAnalyticsResponse,
    type ManifestDailyPoint,
    type ManifestDeviceLayout,
    type ManifestIssueBreakdownRow,
    type ManifestIssueCounts,
    type ManifestPickerStat,
    type ManifestSessionRow,
    type ManifestSessionStatus,
    type ManifestSourceKind,
} from '../../../shared/manifest/telemetry';

/**
 * Pure aggregation for Reports → Manifest (`get-manifest-analytics`).
 * No I/O so every KPI, median duration, issue rollup and leaderboard rule
 * is deterministic and unit-tested.
 */

export interface DbManifestSessionRow {
    id: string;
    user_id: string | null;
    picker_name: string | null;
    picker_email: string | null;
    order_number: string | null;
    buyer: string | null;
    buyer_license: string | null;
    source_kind: ManifestSourceKind;
    is_sample: boolean;
    device_layout: ManifestDeviceLayout | null;
    status: ManifestSessionStatus;
    loaded_at: string | Date;
    first_scan_at: string | Date | null;
    last_scan_at: string | Date | null;
    completed_at: string | Date | null;
    lines_count: number;
    lines_complete: number;
    packages_expected: number;
    packages_scanned: number;
    units_scanned: number;
    wholesale_value: string | number | null;
    metrc_checks_count: number;
    metrc_packages_checked: number;
    issues_caught_total: number;
    issues_caught_counts: ManifestIssueCounts | null;
    issues_resolved: boolean;
    exports_count: number;
    emails_sent_count: number;
    validations_count: number;
    validations_failed_count: number;
    transfers_submitted_count: number;
    manifest_numbers: string[] | null;
    updated_at: string | Date;
}

export interface DbManifestEventCountRow {
    event_type: string;
    total: number;
    failed: number;
    last_at: string | Date;
}

const COMPLETED_STATUSES = new Set<ManifestSessionStatus>(['exported', 'emailed', 'submitted']);
// Ignore idle overnight sessions (> 8 hours) when computing pick speed so one
// tab left open until morning doesn't distort cases/min or median duration.
const MAX_REASONABLE_PICK_SECONDS = 8 * 60 * 60;

function toIso(v: string | Date | null | undefined): string | null {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toMs(v: string | Date | null | undefined): number | null {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/**
 * Active picking duration for one order in seconds:
 *   first_scan_at → completed_at (if exported/emailed/submitted), else
 *   first_scan_at → last_scan_at (when >= 2 scans or positive span), else
 *   loaded_at → completed_at.
 * Returns null when the order has no meaningful timing span or exceeds 8 hours.
 */
export function computePickSeconds(r: Pick<DbManifestSessionRow, 'loaded_at' | 'first_scan_at' | 'last_scan_at' | 'completed_at'>): number | null {
    const start = toMs(r.first_scan_at) ?? toMs(r.loaded_at);
    const end = toMs(r.completed_at) ?? toMs(r.last_scan_at);
    if (start === null || end === null || end <= start) return null;
    const secs = Math.round((end - start) / 1000);
    if (secs <= 0 || secs > MAX_REASONABLE_PICK_SECONDS) return null;
    return secs;
}

export function isCompletedSession(r: Pick<DbManifestSessionRow, 'status' | 'exports_count' | 'emails_sent_count' | 'transfers_submitted_count'>): boolean {
    return (
        COMPLETED_STATUSES.has(r.status) ||
        r.exports_count > 0 ||
        r.emails_sent_count > 0 ||
        r.transfers_submitted_count > 0
    );
}

export function emptyManifestAnalytics(windowDays: number, includeSamples: boolean, migrationPending = false): ManifestAnalyticsResponse {
    return {
        windowDays,
        includeSamples,
        ...(migrationPending ? { migrationPending: true } : {}),
        summary: {
            ordersTotal: 0,
            ordersCompleted: 0,
            ordersWithMetrcCheck: 0,
            ordersWithIssuesCaught: 0,
            ordersWithIssuesResolved: 0,
            activePickers: 0,
            packagesExpected: 0,
            packagesScanned: 0,
            unitsScanned: 0,
            wholesaleValue: 0,
            metrcChecksTotal: 0,
            metrcPackagesChecked: 0,
            issuesCaughtTotal: 0,
            reconciliationIssuesTotal: 0,
            scanIssuesTotal: 0,
            exportsTotal: 0,
            emailsSentTotal: 0,
            validationsTotal: 0,
            validationsFailedTotal: 0,
            transfersSubmittedTotal: 0,
            medianPickSeconds: null,
            casesPerMinute: null,
            functionEventsTotal: 0,
            lastActivityAt: null,
        },
        daily: [],
        issuesByType: [],
        byPicker: [],
        bySource: [],
        byDevice: [],
        byDelivery: [],
        recentSessions: [],
        recentEventCounts: [],
    };
}

export function aggregateManifestAnalytics(
    sessions: readonly DbManifestSessionRow[],
    eventCounts: readonly DbManifestEventCountRow[],
    opts: { windowDays: number; includeSamples: boolean; recentLimit?: number },
): ManifestAnalyticsResponse {
    const recentLimit = opts.recentLimit ?? 50;
    const dailyMap = new Map<string, ManifestDailyPoint>();
    const issueMap = new Map<string, { count: number; ordersAffected: number }>();
    const pickerMap = new Map<
        string,
        {
            userId: string | null;
            name: string;
            email: string | null;
            orders: number;
            completedOrders: number;
            packagesScanned: number;
            issuesCaught: number;
            transfersSubmitted: number;
            exports: number;
            pickSeconds: number[];
            lastActiveAt: string;
        }
    >();
    const sourceMap = new Map<string, number>();
    const deviceMap = new Map<string, number>();
    const deliveryMap = new Map<string, number>();

    let ordersCompleted = 0;
    let ordersWithMetrcCheck = 0;
    let ordersWithIssuesCaught = 0;
    let ordersWithIssuesResolved = 0;
    let packagesExpected = 0;
    let packagesScanned = 0;
    let unitsScanned = 0;
    let wholesaleValue = 0;
    let metrcChecksTotal = 0;
    let metrcPackagesChecked = 0;
    let issuesCaughtTotal = 0;
    let reconciliationIssuesTotal = 0;
    let scanIssuesTotal = 0;
    let exportsTotal = 0;
    let emailsSentTotal = 0;
    let validationsTotal = 0;
    let validationsFailedTotal = 0;
    let transfersSubmittedTotal = 0;
    const allPickSeconds: number[] = [];
    let timedPackages = 0;
    let timedSeconds = 0;
    let lastActivityAt: string | null = null;

    const bumpLast = (iso: string | null) => {
        if (iso && (!lastActivityAt || iso > lastActivityAt)) lastActivityAt = iso;
    };

    const recentSessions: ManifestSessionRow[] = [];

    for (const r of sessions) {
        const loadedIso = toIso(r.loaded_at) ?? new Date().toISOString();
        const completedIso = toIso(r.completed_at);
        const updatedIso = toIso(r.updated_at) ?? loadedIso;
        bumpLast(updatedIso);

        const counts = (r.issues_caught_counts ?? {}) as ManifestIssueCounts;
        const rowIssuesTotal = Math.max(Number(r.issues_caught_total) || 0, totalIssueCount(counts));
        const rowReconIssues = reconciliationIssueCount(counts);
        const rowScanIssues = Math.max(0, rowIssuesTotal - rowReconIssues);
        const completed = isCompletedSession(r);
        const pickSeconds = computePickSeconds(r);
        const val = r.wholesale_value == null ? null : Number(r.wholesale_value);

        if (completed) ordersCompleted++;
        if (r.metrc_checks_count > 0) ordersWithMetrcCheck++;
        if (rowIssuesTotal > 0) ordersWithIssuesCaught++;
        if (rowIssuesTotal > 0 && r.issues_resolved) ordersWithIssuesResolved++;

        packagesExpected += Number(r.packages_expected) || 0;
        packagesScanned += Number(r.packages_scanned) || 0;
        unitsScanned += Number(r.units_scanned) || 0;
        if (val != null && Number.isFinite(val)) wholesaleValue += val;

        metrcChecksTotal += Number(r.metrc_checks_count) || 0;
        metrcPackagesChecked += Number(r.metrc_packages_checked) || 0;
        issuesCaughtTotal += rowIssuesTotal;
        reconciliationIssuesTotal += rowReconIssues;
        scanIssuesTotal += rowScanIssues;
        exportsTotal += Number(r.exports_count) || 0;
        emailsSentTotal += Number(r.emails_sent_count) || 0;
        validationsTotal += Number(r.validations_count) || 0;
        validationsFailedTotal += Number(r.validations_failed_count) || 0;
        transfersSubmittedTotal += Number(r.transfers_submitted_count) || 0;

        if (pickSeconds !== null) {
            allPickSeconds.push(pickSeconds);
            if (r.packages_scanned > 0) {
                timedPackages += r.packages_scanned;
                timedSeconds += pickSeconds;
            }
        }

        // Daily series keyed by UTC date of loaded_at
        const day = loadedIso.slice(0, 10);
        const dp = dailyMap.get(day) ?? { date: day, orders: 0, packages: 0, issuesCaught: 0, transfersSubmitted: 0, exports: 0 };
        dp.orders++;
        dp.packages += Number(r.packages_scanned) || 0;
        dp.issuesCaught += rowIssuesTotal;
        dp.transfersSubmitted += Number(r.transfers_submitted_count) || 0;
        dp.exports += (Number(r.exports_count) || 0) + (Number(r.emails_sent_count) || 0);
        dailyMap.set(day, dp);

        // Issue breakdown by type
        for (const [k, rawN] of Object.entries(counts)) {
            const n = Number(rawN);
            if (!Number.isFinite(n) || n <= 0) continue;
            const entry = issueMap.get(k) ?? { count: 0, ordersAffected: 0 };
            entry.count += Math.floor(n);
            entry.ordersAffected++;
            issueMap.set(k, entry);
        }

        // Picker leaderboard
        const pickerKey = r.user_id ?? '__unknown__';
        const pickerName = r.picker_name?.trim() || r.picker_email?.trim() || 'Unknown picker';
        const p = pickerMap.get(pickerKey) ?? {
            userId: r.user_id,
            name: pickerName,
            email: r.picker_email,
            orders: 0,
            completedOrders: 0,
            packagesScanned: 0,
            issuesCaught: 0,
            transfersSubmitted: 0,
            exports: 0,
            pickSeconds: [],
            lastActiveAt: updatedIso,
        };
        p.orders++;
        if (completed) p.completedOrders++;
        p.packagesScanned += Number(r.packages_scanned) || 0;
        p.issuesCaught += rowIssuesTotal;
        p.transfersSubmitted += Number(r.transfers_submitted_count) || 0;
        p.exports += (Number(r.exports_count) || 0) + (Number(r.emails_sent_count) || 0);
        if (pickSeconds !== null) p.pickSeconds.push(pickSeconds);
        if (updatedIso > p.lastActiveAt) p.lastActiveAt = updatedIso;
        pickerMap.set(pickerKey, p);

        // Channels
        sourceMap.set(r.source_kind, (sourceMap.get(r.source_kind) ?? 0) + 1);
        deviceMap.set(r.device_layout ?? 'unknown', (deviceMap.get(r.device_layout ?? 'unknown') ?? 0) + 1);
        if (r.transfers_submitted_count > 0) deliveryMap.set('metrc_submit', (deliveryMap.get('metrc_submit') ?? 0) + 1);
        if (r.validations_count > 0) deliveryMap.set('metrc_validate', (deliveryMap.get('metrc_validate') ?? 0) + 1);
        if (r.exports_count > 0) deliveryMap.set('t3csv_export', (deliveryMap.get('t3csv_export') ?? 0) + 1);
        if (r.emails_sent_count > 0) deliveryMap.set('email', (deliveryMap.get('email') ?? 0) + 1);

        if (recentSessions.length < recentLimit) {
            recentSessions.push({
                id: r.id,
                orderNumber: r.order_number,
                buyer: r.buyer,
                buyerLicense: r.buyer_license,
                sourceKind: r.source_kind,
                isSample: r.is_sample,
                deviceLayout: r.device_layout,
                status: r.status,
                pickerName,
                loadedAt: loadedIso,
                completedAt: completedIso,
                pickSeconds,
                linesCount: Number(r.lines_count) || 0,
                linesComplete: Number(r.lines_complete) || 0,
                packagesExpected: Number(r.packages_expected) || 0,
                packagesScanned: Number(r.packages_scanned) || 0,
                unitsScanned: Number(r.units_scanned) || 0,
                wholesaleValue: val != null && Number.isFinite(val) ? Math.round(val * 100) / 100 : null,
                metrcChecksCount: Number(r.metrc_checks_count) || 0,
                issuesCaughtTotal: rowIssuesTotal,
                issuesResolved: r.issues_resolved,
                issuesCaughtCounts: counts,
                exportsCount: Number(r.exports_count) || 0,
                emailsSentCount: Number(r.emails_sent_count) || 0,
                validationsCount: Number(r.validations_count) || 0,
                transfersSubmittedCount: Number(r.transfers_submitted_count) || 0,
                manifestNumbers: Array.isArray(r.manifest_numbers) ? r.manifest_numbers : [],
            });
        }
    }

    const recentEventCounts = eventCounts
        .map((e) => {
            const lastIso = toIso(e.last_at) ?? new Date().toISOString();
            bumpLast(lastIso);
            return {
                eventType: e.event_type,
                total: Number(e.total) || 0,
                failed: Number(e.failed) || 0,
                lastAt: lastIso,
            };
        })
        .sort((a, b) => b.total - a.total);

    const functionEventsTotal = recentEventCounts.reduce((acc, e) => acc + e.total, 0);

    // Order issues by count desc, then catalog order
    const catalogOrder = new Map<string, number>(MANIFEST_ISSUE_CATALOG.map((d, i) => [d.key, i]));
    const issuesByType: ManifestIssueBreakdownRow[] = [...issueMap.entries()]
        .map(([key, v]) => {
            const def = manifestIssueDef(key);
            return {
                key,
                label: manifestIssueLabel(key),
                group: def?.group ?? 'reconciliation',
                severity: def?.severity ?? 'medium',
                count: v.count,
                ordersAffected: v.ordersAffected,
            };
        })
        .sort((a, b) => b.count - a.count || (catalogOrder.get(a.key) ?? 99) - (catalogOrder.get(b.key) ?? 99));

    const byPicker: ManifestPickerStat[] = [...pickerMap.values()]
        .map((p) => ({
            userId: p.userId,
            name: p.name,
            email: p.email,
            orders: p.orders,
            completedOrders: p.completedOrders,
            packagesScanned: p.packagesScanned,
            issuesCaught: p.issuesCaught,
            transfersSubmitted: p.transfersSubmitted,
            exports: p.exports,
            medianPickSeconds: computeMedian(p.pickSeconds),
            lastActiveAt: p.lastActiveAt,
        }))
        .sort((a, b) => b.orders - a.orders || b.packagesScanned - a.packagesScanned);

    const daily = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));
    const casesPerMinute = timedSeconds >= 10 && timedPackages > 0 ? Math.round((timedPackages / (timedSeconds / 60)) * 10) / 10 : null;

    return {
        windowDays: opts.windowDays,
        includeSamples: opts.includeSamples,
        summary: {
            ordersTotal: sessions.length,
            ordersCompleted,
            ordersWithMetrcCheck,
            ordersWithIssuesCaught,
            ordersWithIssuesResolved,
            activePickers: new Set(sessions.map((s) => s.user_id).filter(Boolean)).size || pickerMap.size,
            packagesExpected,
            packagesScanned,
            unitsScanned,
            wholesaleValue: Math.round(wholesaleValue * 100) / 100,
            metrcChecksTotal,
            metrcPackagesChecked,
            issuesCaughtTotal,
            reconciliationIssuesTotal,
            scanIssuesTotal,
            exportsTotal,
            emailsSentTotal,
            validationsTotal,
            validationsFailedTotal,
            transfersSubmittedTotal,
            medianPickSeconds: computeMedian(allPickSeconds),
            casesPerMinute,
            functionEventsTotal,
            lastActivityAt,
        },
        daily,
        issuesByType,
        byPicker,
        bySource: [...sourceMap.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
        byDevice: [...deviceMap.entries()].map(([layout, count]) => ({ layout, count })).sort((a, b) => b.count - a.count),
        byDelivery: [...deliveryMap.entries()].map(([channel, count]) => ({ channel, count })).sort((a, b) => b.count - a.count),
        recentSessions,
        recentEventCounts,
    };
}
