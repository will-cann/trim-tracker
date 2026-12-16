import { sql } from './db';
import {
    higherSessionStatus,
    isUuid,
    MANIFEST_SESSION_HEADER,
    mergeIssueCounts,
    totalIssueCount,
    type ManifestDeviceLayout,
    type ManifestEventType,
    type ManifestIssueCounts,
    type ManifestScanSources,
    type ManifestSessionSnapshot,
    type ManifestSessionStatus,
    type ManifestSourceKind,
} from '../../../shared/manifest/telemetry';

/**
 * Persistence for `manifest_sessions` and `manifest_events` (migration 071).
 *
 * Telemetry is strictly best-effort on operational endpoints: if migration 071
 * has not been applied yet (Postgres 42P01) or the database is unreachable,
 * callers keep working without failing the picker's operation.
 */

let warnedMissingTables = false;

export function isMissingTelemetryTable(err: unknown): boolean {
    return (err as { code?: string } | null)?.code === '42P01';
}

function isNoConnectionError(err: unknown): boolean {
    return err instanceof Error && err.message.includes('No database connection string');
}

function warnMissingOnce() {
    if (!warnedMissingTables) {
        warnedMissingTables = true;
        console.warn('manifest_sessions / manifest_events tables do not exist yet; run migrations/071_manifest_sessions.sql.');
    }
}

export function sessionIdFromHeaders(headers: Record<string, string | undefined>): string | null {
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === MANIFEST_SESSION_HEADER && isUuid(v)) {
            return v.trim().toLowerCase();
        }
    }
    return null;
}

export interface RecordManifestEventInput {
    companyId: string;
    userId?: string | null;
    sessionId?: string | null;
    eventType: ManifestEventType;
    orderNumber?: string | null;
    licenseNumber?: string | null;
    ok?: boolean;
    durationMs?: number | null;
    errorCode?: string | null;
    details?: Record<string, unknown>;
}

/**
 * Append a single manifest picker event. Never throws so operational endpoints
 * (`parse-pick-list`, `t3-*`, `send-manifest-email`) are never disrupted.
 */
export async function recordManifestEvent(input: RecordManifestEventInput): Promise<boolean> {
    try {
        const sessionId = isUuid(input.sessionId) ? input.sessionId.trim().toLowerCase() : null;
        const userId = isUuid(input.userId) ? input.userId.trim().toLowerCase() : null;
        const durationMs =
            typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
                ? Math.round(input.durationMs)
                : null;
        const orderNumber = input.orderNumber ? String(input.orderNumber).trim().slice(0, 120) : null;
        const licenseNumber = input.licenseNumber ? String(input.licenseNumber).trim().toUpperCase().slice(0, 64) : null;
        const errorCode = input.errorCode ? String(input.errorCode).trim().slice(0, 64) : null;
        const details = input.details && typeof input.details === 'object' ? input.details : {};

        await sql`
            INSERT INTO manifest_events (
                company_id, user_id, session_id, event_type,
                order_number, license_number, ok, duration_ms, error_code, details
            ) VALUES (
                ${input.companyId}, ${userId}, ${sessionId}, ${input.eventType},
                ${orderNumber}, ${licenseNumber}, ${input.ok !== false}, ${durationMs}, ${errorCode},
                ${JSON.stringify(details)}::jsonb
            )
        `;
        return true;
    } catch (err) {
        if (isMissingTelemetryTable(err)) {
            warnMissingOnce();
            return false;
        }
        if (isNoConnectionError(err)) return false;
        console.error('manifest telemetry event write failed:', err);
        return false;
    }
}

const VALID_SOURCES = new Set<ManifestSourceKind>(['pdf', 'image', 'csv', 'paste', 'sample']);
const VALID_LAYOUTS = new Set<ManifestDeviceLayout>(['phone', 'laptop']);
const VALID_STATUSES = new Set<ManifestSessionStatus>(['picking', 'checked', 'validated', 'exported', 'emailed', 'submitted']);

function cleanIso(v: unknown): string | null {
    if (typeof v !== 'string' || !v.trim()) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function cleanInt(v: unknown, max = 1_000_000): number {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(max, Math.floor(n));
}

function cleanMoney(v: unknown): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n * 100) / 100;
}

function cleanStr(v: unknown, max = 200): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    return s ? s.slice(0, max) : null;
}

function cleanStringArray(v: unknown, maxItems = 32, maxLen = 64): string[] {
    if (!Array.isArray(v)) return [];
    const out = new Set<string>();
    for (const item of v) {
        if (typeof item === 'string' && item.trim()) {
            out.add(item.trim().slice(0, maxLen));
            if (out.size >= maxItems) break;
        }
    }
    return [...out];
}

function cleanScanSources(v: unknown): ManifestScanSources {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const out: ManifestScanSources = {};
    for (const k of ['camera', 'manual', 'usb', 'recorded'] as const) {
        const n = cleanInt(o[k]);
        if (n > 0) out[k] = n;
    }
    return out;
}

export function normalizeSessionSnapshot(raw: unknown): ManifestSessionSnapshot | null {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    if (!isUuid(o.id)) return null;

    const sourceKind: ManifestSourceKind = VALID_SOURCES.has(o.sourceKind as ManifestSourceKind)
        ? (o.sourceKind as ManifestSourceKind)
        : 'csv';
    const deviceLayout: ManifestDeviceLayout | null = VALID_LAYOUTS.has(o.deviceLayout as ManifestDeviceLayout)
        ? (o.deviceLayout as ManifestDeviceLayout)
        : null;
    const status: ManifestSessionStatus = VALID_STATUSES.has(o.status as ManifestSessionStatus)
        ? (o.status as ManifestSessionStatus)
        : 'picking';
    const loadedAt = cleanIso(o.loadedAt) ?? new Date().toISOString();

    return {
        id: o.id.trim().toLowerCase(),
        orderNumber: cleanStr(o.orderNumber, 120),
        buyer: cleanStr(o.buyer, 200),
        buyerLicense: cleanStr(o.buyerLicense, 64)?.toUpperCase() ?? null,
        sourceName: cleanStr(o.sourceName, 200),
        sourceKind,
        isSample: o.isSample === true || sourceKind === 'sample',
        deviceLayout,
        status,
        loadedAt,
        firstScanAt: cleanIso(o.firstScanAt),
        lastScanAt: cleanIso(o.lastScanAt),
        firstCheckedAt: cleanIso(o.firstCheckedAt),
        completedAt: cleanIso(o.completedAt),
        linesCount: cleanInt(o.linesCount, 5000),
        linesComplete: cleanInt(o.linesComplete, 5000),
        packagesExpected: cleanInt(o.packagesExpected, 50_000),
        packagesScanned: cleanInt(o.packagesScanned, 50_000),
        unitsExpected: cleanInt(o.unitsExpected, 10_000_000),
        unitsScanned: cleanInt(o.unitsScanned, 10_000_000),
        wholesaleValue: cleanMoney(o.wholesaleValue),
        originLicenses: cleanStringArray(o.originLicenses, 16, 64),
        scanSources: cleanScanSources(o.scanSources),
        metrcChecksCount: cleanInt(o.metrcChecksCount, 1000),
        metrcPackagesChecked: cleanInt(o.metrcPackagesChecked, 50_000),
        metrcPackagesClean: cleanInt(o.metrcPackagesClean, 50_000),
        latestBadCount: cleanInt(o.latestBadCount, 50_000),
        latestWarnCount: cleanInt(o.latestWarnCount, 50_000),
        issuesCaughtCounts: mergeIssueCounts(null, (o.issuesCaughtCounts ?? {}) as ManifestIssueCounts),
        issuesResolved: o.issuesResolved === true,
        scanWarningsCount: cleanInt(o.scanWarningsCount, 50_000),
        scanRejectsCount: cleanInt(o.scanRejectsCount, 50_000),
        exportsCount: cleanInt(o.exportsCount, 1000),
        emailsSentCount: cleanInt(o.emailsSentCount, 1000),
        validationsCount: cleanInt(o.validationsCount, 1000),
        validationsFailedCount: cleanInt(o.validationsFailedCount, 1000),
        transfersSubmittedCount: cleanInt(o.transfersSubmittedCount, 1000),
        manifestNumbers: cleanStringArray(o.manifestNumbers, 32, 64),
    };
}

interface ExistingSessionRow {
    status: ManifestSessionStatus;
    loaded_at: string;
    first_scan_at: string | null;
    last_scan_at: string | null;
    first_checked_at: string | null;
    completed_at: string | null;
    origin_licenses: string[] | null;
    metrc_checks_count: number;
    issues_caught_counts: ManifestIssueCounts | null;
    issues_resolved: boolean;
    scan_warnings_count: number;
    scan_rejects_count: number;
    exports_count: number;
    emails_sent_count: number;
    validations_count: number;
    validations_failed_count: number;
    transfers_submitted_count: number;
    manifest_numbers: string[] | null;
}

function minIso(a: string | null, b: string | null): string | null {
    if (!a) return b;
    if (!b) return a;
    return new Date(a).getTime() <= new Date(b).getTime() ? a : b;
}

function maxIso(a: string | null, b: string | null): string | null {
    if (!a) return b;
    if (!b) return a;
    return new Date(a).getTime() >= new Date(b).getTime() ? a : b;
}

/**
 * Upsert one manifest picker session with monotonic merges so out-of-order
 * client flushes or subsequent re-checks never erase caught issues, earlier
 * start times, or completed statuses.
 */
export async function upsertManifestSession(
    companyId: string,
    userId: string | null,
    snapshot: ManifestSessionSnapshot,
): Promise<{ saved: boolean; migrationPending?: boolean }> {
    try {
        const { rows: existingRows } = await sql`
            SELECT status, loaded_at, first_scan_at, last_scan_at, first_checked_at, completed_at,
                   origin_licenses, metrc_checks_count, issues_caught_counts, issues_resolved,
                   scan_warnings_count, scan_rejects_count, exports_count, emails_sent_count,
                   validations_count, validations_failed_count, transfers_submitted_count, manifest_numbers
              FROM manifest_sessions
             WHERE id = ${snapshot.id} AND company_id = ${companyId}
        `;
        const prev = (existingRows[0] ?? null) as ExistingSessionRow | null;

        const status = prev ? higherSessionStatus(prev.status, snapshot.status) : snapshot.status;
        const loadedAt = minIso(prev?.loaded_at ? new Date(prev.loaded_at).toISOString() : null, snapshot.loadedAt) ?? snapshot.loadedAt;
        const firstScanAt = minIso(prev?.first_scan_at ? new Date(prev.first_scan_at).toISOString() : null, snapshot.firstScanAt);
        const lastScanAt = maxIso(prev?.last_scan_at ? new Date(prev.last_scan_at).toISOString() : null, snapshot.lastScanAt);
        const firstCheckedAt = minIso(prev?.first_checked_at ? new Date(prev.first_checked_at).toISOString() : null, snapshot.firstCheckedAt);
        const completedAt = minIso(prev?.completed_at ? new Date(prev.completed_at).toISOString() : null, snapshot.completedAt);

        const issuesCounts = mergeIssueCounts(prev?.issues_caught_counts, snapshot.issuesCaughtCounts);
        const issuesTotal = totalIssueCount(issuesCounts);
        const issuesResolved =
            Boolean(prev?.issues_resolved) ||
            snapshot.issuesResolved ||
            (issuesTotal > 0 && snapshot.metrcChecksCount > 0 && snapshot.latestBadCount === 0);

        const originLicenses = Array.from(new Set([...(Array.isArray(prev?.origin_licenses) ? prev.origin_licenses : []), ...snapshot.originLicenses]));
        const manifestNumbers = Array.from(new Set([...(Array.isArray(prev?.manifest_numbers) ? prev.manifest_numbers : []), ...snapshot.manifestNumbers]));

        const metrcChecksCount = Math.max(prev?.metrc_checks_count ?? 0, snapshot.metrcChecksCount);
        const scanWarningsCount = Math.max(prev?.scan_warnings_count ?? 0, snapshot.scanWarningsCount);
        const scanRejectsCount = Math.max(prev?.scan_rejects_count ?? 0, snapshot.scanRejectsCount);
        const exportsCount = Math.max(prev?.exports_count ?? 0, snapshot.exportsCount);
        const emailsSentCount = Math.max(prev?.emails_sent_count ?? 0, snapshot.emailsSentCount);
        const validationsCount = Math.max(prev?.validations_count ?? 0, snapshot.validationsCount);
        const validationsFailedCount = Math.max(prev?.validations_failed_count ?? 0, snapshot.validationsFailedCount);
        const transfersSubmittedCount = Math.max(prev?.transfers_submitted_count ?? 0, snapshot.transfersSubmittedCount);
        const cleanUserId = isUuid(userId) ? userId.trim().toLowerCase() : null;

        await sql`
            INSERT INTO manifest_sessions (
                id, company_id, user_id,
                order_number, buyer, buyer_license, source_name, source_kind, is_sample, device_layout,
                status, loaded_at, first_scan_at, last_scan_at, first_checked_at, completed_at,
                lines_count, lines_complete, packages_expected, packages_scanned,
                units_expected, units_scanned, wholesale_value, origin_licenses, scan_sources,
                metrc_checks_count, metrc_packages_checked, metrc_packages_clean,
                latest_bad_count, latest_warn_count, issues_caught_total, issues_caught_counts, issues_resolved,
                scan_warnings_count, scan_rejects_count,
                exports_count, emails_sent_count, validations_count, validations_failed_count,
                transfers_submitted_count, manifest_numbers, updated_at
            ) VALUES (
                ${snapshot.id}, ${companyId}, ${cleanUserId},
                ${snapshot.orderNumber}, ${snapshot.buyer}, ${snapshot.buyerLicense},
                ${snapshot.sourceName}, ${snapshot.sourceKind}, ${snapshot.isSample}, ${snapshot.deviceLayout},
                ${status}, ${loadedAt}::timestamptz, ${firstScanAt}::timestamptz, ${lastScanAt}::timestamptz,
                ${firstCheckedAt}::timestamptz, ${completedAt}::timestamptz,
                ${snapshot.linesCount}, ${snapshot.linesComplete}, ${snapshot.packagesExpected}, ${snapshot.packagesScanned},
                ${snapshot.unitsExpected}, ${snapshot.unitsScanned}, ${snapshot.wholesaleValue},
                ${JSON.stringify(originLicenses)}::jsonb, ${JSON.stringify(snapshot.scanSources)}::jsonb,
                ${metrcChecksCount}, ${snapshot.metrcPackagesChecked}, ${snapshot.metrcPackagesClean},
                ${snapshot.latestBadCount}, ${snapshot.latestWarnCount}, ${issuesTotal},
                ${JSON.stringify(issuesCounts)}::jsonb, ${issuesResolved},
                ${scanWarningsCount}, ${scanRejectsCount},
                ${exportsCount}, ${emailsSentCount}, ${validationsCount}, ${validationsFailedCount},
                ${transfersSubmittedCount}, ${JSON.stringify(manifestNumbers)}::jsonb, NOW()
            )
            ON CONFLICT (id) DO UPDATE SET
                order_number = COALESCE(EXCLUDED.order_number, manifest_sessions.order_number),
                buyer = COALESCE(EXCLUDED.buyer, manifest_sessions.buyer),
                buyer_license = COALESCE(EXCLUDED.buyer_license, manifest_sessions.buyer_license),
                source_name = COALESCE(EXCLUDED.source_name, manifest_sessions.source_name),
                device_layout = COALESCE(EXCLUDED.device_layout, manifest_sessions.device_layout),
                status = EXCLUDED.status,
                loaded_at = EXCLUDED.loaded_at,
                first_scan_at = EXCLUDED.first_scan_at,
                last_scan_at = EXCLUDED.last_scan_at,
                first_checked_at = EXCLUDED.first_checked_at,
                completed_at = EXCLUDED.completed_at,
                lines_count = EXCLUDED.lines_count,
                lines_complete = EXCLUDED.lines_complete,
                packages_expected = EXCLUDED.packages_expected,
                packages_scanned = EXCLUDED.packages_scanned,
                units_expected = EXCLUDED.units_expected,
                units_scanned = EXCLUDED.units_scanned,
                wholesale_value = COALESCE(EXCLUDED.wholesale_value, manifest_sessions.wholesale_value),
                origin_licenses = EXCLUDED.origin_licenses,
                scan_sources = EXCLUDED.scan_sources,
                metrc_checks_count = EXCLUDED.metrc_checks_count,
                metrc_packages_checked = EXCLUDED.metrc_packages_checked,
                metrc_packages_clean = EXCLUDED.metrc_packages_clean,
                latest_bad_count = EXCLUDED.latest_bad_count,
                latest_warn_count = EXCLUDED.latest_warn_count,
                issues_caught_total = EXCLUDED.issues_caught_total,
                issues_caught_counts = EXCLUDED.issues_caught_counts,
                issues_resolved = EXCLUDED.issues_resolved,
                scan_warnings_count = EXCLUDED.scan_warnings_count,
                scan_rejects_count = EXCLUDED.scan_rejects_count,
                exports_count = EXCLUDED.exports_count,
                emails_sent_count = EXCLUDED.emails_sent_count,
                validations_count = EXCLUDED.validations_count,
                validations_failed_count = EXCLUDED.validations_failed_count,
                transfers_submitted_count = EXCLUDED.transfers_submitted_count,
                manifest_numbers = EXCLUDED.manifest_numbers,
                updated_at = NOW()
            WHERE manifest_sessions.company_id = EXCLUDED.company_id
        `;
        return { saved: true };
    } catch (err) {
        if (isMissingTelemetryTable(err)) {
            warnMissingOnce();
            return { saved: false, migrationPending: true };
        }
        if (isNoConnectionError(err)) return { saved: false };
        console.error('manifest session upsert failed:', err);
        return { saved: false };
    }
}
