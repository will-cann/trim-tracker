import {
  mergeIssueCounts,
  totalIssueCount,
  type ManifestClientEvent,
  type ManifestDeviceLayout,
  type ManifestIssueCounts,
  type ManifestIssueKey,
  type ManifestScanSources,
  type ManifestSessionSnapshot,
  type ManifestSessionStatus,
  type ManifestSourceKind,
  type ManifestTelemetryRequest,
} from '../../../shared/manifest/telemetry'
import { authHeaders } from './authToken'
import { summarize, type ScanFailReason } from './order'
import { reconcileOrder, type Reconciliation } from './reconcile'
import { SAMPLE_PICKLIST_NAME } from '../sample/proper4934'
import type { OrderState, OrderTelemetry } from '../types'

/**
 * Client-side outcome tracking for the manifest picker.
 *
 * Keeps a durable session UUID and cumulative caught-issue counters on
 * `OrderState` (persisted in localStorage) and flushes snapshots + milestone
 * events to `POST /.netlify/functions/manifest-telemetry` without ever
 * blocking the picker or throwing on network failures.
 */

export function createSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16)
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

export function inferSourceKind(sourceName: string, explicit?: ManifestSourceKind): ManifestSourceKind {
  if (explicit) return explicit
  if (sourceName === SAMPLE_PICKLIST_NAME) return 'sample'
  if (/\.pdf$/i.test(sourceName)) return 'pdf'
  if (/\.(png|jpe?g|webp|heic|gif)$/i.test(sourceName)) return 'image'
  if (/pasted/i.test(sourceName)) return 'paste'
  return 'csv'
}

export function createOrderTelemetry(sourceName: string, sourceKind?: ManifestSourceKind): OrderTelemetry {
  const kind = inferSourceKind(sourceName, sourceKind)
  return {
    sessionId: createSessionId(),
    sourceKind: kind,
    isSample: kind === 'sample' || sourceName === SAMPLE_PICKLIST_NAME,
    metrcChecksCount: 0,
    issuesCaughtCounts: {},
    issuesResolved: false,
    scanWarningsCount: 0,
    scanRejectsCount: 0,
    exportsCount: 0,
    emailsSentCount: 0,
    validationsCount: 0,
    validationsFailedCount: 0,
    transfersSubmittedCount: 0,
  }
}

export function ensureOrderTelemetry(order: OrderState, sourceKind?: ManifestSourceKind): OrderState {
  if (order.telemetry?.sessionId) return order
  return { ...order, telemetry: createOrderTelemetry(order.sourceName, sourceKind) }
}

function bumpIssue(counts: ManifestIssueCounts, key: ManifestIssueKey, by = 1): ManifestIssueCounts {
  return { ...counts, [key]: (counts[key] ?? 0) + by }
}

/** Extract per-category Metrc / Apex / Invoice catches from a reconciliation pass. */
export function extractReconciliationIssues(recon: Reconciliation): ManifestIssueCounts {
  const counts: ManifestIssueCounts = {}
  const inc = (k: ManifestIssueKey) => {
    counts[k] = (counts[k] ?? 0) + 1
  }
  for (const lf of recon.lines) {
    if (lf.units.verdict === 'bad') inc('units_mismatch')
    if (lf.invoice.verdict === 'bad') inc('invoice_mismatch')
    for (const pf of lf.packages) {
      if (!pf.facts) continue
      if (pf.eligibility.verdict === 'bad') {
        if (pf.facts.state === 'other_license') inc('wrong_license')
        else if (pf.facts.state === 'active_not_eligible') inc('blocked_in_metrc')
        else if (pf.facts.state === 'not_found') inc('not_found')
      }
      if (pf.lot.verdict === 'bad') inc('wrong_lot')
      if (pf.quantity.verdict === 'bad') inc('wrong_quantity')
      if (pf.product.verdict === 'bad' || pf.product.verdict === 'warn') inc('wrong_product')
      if (pf.lab.verdict === 'bad') inc('lab_failed')
      else if (pf.lab.verdict === 'warn') inc('lab_pending')
    }
  }
  return counts
}

/** Record a scan-time reject or warning so warehouse catches count toward outcomes. */
export function recordScanReject(
  order: OrderState,
  reason: ScanFailReason | 'no-open-line' | 'off-list-case',
): OrderState {
  const ensured = ensureOrderTelemetry(order)
  const t = ensured.telemetry!
  let counts = t.issuesCaughtCounts
  let scanRejectsCount = t.scanRejectsCount
  let scanWarningsCount = t.scanWarningsCount

  if (reason === 'case-id' || reason === 'lucid-id') {
    scanRejectsCount++
    counts = bumpIssue(counts, 'lucid_qr')
  } else if (reason === 'duplicate-here' || reason === 'duplicate-elsewhere') {
    scanRejectsCount++
    counts = bumpIssue(counts, 'duplicate_scan')
  } else if (reason === 'is-lot-tag') {
    scanRejectsCount++
    counts = bumpIssue(counts, 'lot_tag_scanned')
  } else if (reason === 'off-list-case') {
    scanWarningsCount++
    counts = bumpIssue(counts, 'off_list_case')
  } else if (reason === 'invalid') {
    scanRejectsCount++
  }

  return {
    ...ensured,
    telemetry: { ...t, issuesCaughtCounts: counts, scanRejectsCount, scanWarningsCount },
  }
}

export function recordScanWarning(order: OrderState, warning: string | undefined): OrderState {
  if (!warning) return order
  const ensured = ensureOrderTelemetry(order)
  const t = ensured.telemetry!
  let counts = t.issuesCaughtCounts
  if (/Not among the cases Apex recorded/i.test(warning)) {
    counts = bumpIssue(counts, 'unrecorded_tag')
  }
  if (/on a line that expects/i.test(warning)) {
    counts = bumpIssue(counts, 'over_picked')
  }
  return {
    ...ensured,
    telemetry: { ...t, issuesCaughtCounts: counts, scanWarningsCount: t.scanWarningsCount + 1 },
  }
}

/** Merge a completed Metrc check into the session's cumulative caught-issues record. */
export function recordMetrcCheck(order: OrderState, recon: Reconciliation, checkedAt = Date.now()): OrderState {
  const ensured = ensureOrderTelemetry(order)
  const t = ensured.telemetry!
  const found = extractReconciliationIssues(recon)
  const merged = mergeIssueCounts(t.issuesCaughtCounts, found)
  const hadIssues = totalIssueCount(merged) > 0
  const resolved = t.issuesResolved || (hadIssues && recon.packagesChecked > 0 && recon.bad === 0)
  return {
    ...ensured,
    telemetry: {
      ...t,
      firstCheckedAt: t.firstCheckedAt ?? checkedAt,
      metrcChecksCount: t.metrcChecksCount + 1,
      issuesCaughtCounts: merged,
      issuesResolved: resolved,
    },
  }
}

export type DeliveryOutcomeKind = 'export' | 'email' | 'validate_ok' | 'validate_fail' | 'submit'

export function recordDeliveryOutcome(order: OrderState, kind: DeliveryOutcomeKind, at = Date.now()): OrderState {
  const ensured = ensureOrderTelemetry(order)
  const t = ensured.telemetry!
  const next: OrderTelemetry = { ...t }
  if (kind === 'export') {
    next.exportsCount++
    next.completedAt = next.completedAt ?? at
  } else if (kind === 'email') {
    next.emailsSentCount++
    next.completedAt = next.completedAt ?? at
  } else if (kind === 'validate_ok') {
    next.validationsCount++
  } else if (kind === 'validate_fail') {
    next.validationsCount++
    next.validationsFailedCount++
  } else if (kind === 'submit') {
    next.transfersSubmittedCount++
    next.completedAt = next.completedAt ?? at
  }
  return { ...ensured, telemetry: next }
}

function parseMoney(raw: string | undefined): number | null {
  if (!raw) return null
  const n = Number(raw.replace(/[$,\s]/g, ''))
  return Number.isFinite(n) && n >= 0 ? n : null
}

function deriveStatus(order: OrderState, t: OrderTelemetry): ManifestSessionStatus {
  const submittedCount = Math.max(t.transfersSubmittedCount, Object.keys(order.metrcTransfers ?? {}).length)
  if (submittedCount > 0) return 'submitted'
  if (t.emailsSentCount > 0) return 'emailed'
  if (t.exportsCount > 0) return 'exported'
  if (t.validationsCount > 0) return 'validated'
  if (t.metrcChecksCount > 0 || order.metrc) return 'checked'
  return 'picking'
}

export function buildSessionSnapshot(
  order: OrderState,
  deviceLayout: ManifestDeviceLayout,
): ManifestSessionSnapshot {
  const ensured = ensureOrderTelemetry(order)
  const t = ensured.telemetry!
  const summary = summarize(ensured)
  const recon = reconcileOrder(ensured)
  const first = ensured.lines[0]

  let firstScanMs: number | null = null
  let lastScanMs: number | null = null
  let unitsExpected = 0
  let unitsScanned = 0
  let wholesaleSum = 0
  let hasWholesale = false
  const scanSources: ManifestScanSources = {}

  for (const line of ensured.lines) {
    unitsExpected += line.totalUnits
    const scans = ensured.scans[line.id] ?? []
    unitsScanned += scans.length * line.unitsPerPackage
    const total = parseMoney(ensured.lineTotals[line.id])
    if (total !== null) {
      wholesaleSum += total
      hasWholesale = true
    }
    for (const s of scans) {
      if (firstScanMs === null || s.at < firstScanMs) firstScanMs = s.at
      if (lastScanMs === null || s.at > lastScanMs) lastScanMs = s.at
      scanSources[s.source] = (scanSources[s.source] ?? 0) + 1
    }
  }

  const originLicenses = Array.from(new Set(Object.values(ensured.licenseByProductType).filter(Boolean))).sort()
  const manifestNumbers = Array.from(
    new Set(
      Object.values(ensured.metrcTransfers ?? {})
        .map((tr) => tr.manifestNumber)
        .filter((m): m is string => Boolean(m)),
    ),
  )

  // Include current reconciliation findings in case the snapshot was updated outside recordMetrcCheck.
  const issuesCaughtCounts = ensured.metrc
    ? mergeIssueCounts(t.issuesCaughtCounts, extractReconciliationIssues(recon))
    : t.issuesCaughtCounts

  return {
    id: t.sessionId,
    orderNumber: first?.orderNumber || ensured.header.invoiceNumber || null,
    buyer: first?.buyer || null,
    buyerLicense: ensured.header.recipientLicense || first?.buyerLicense || null,
    sourceName: ensured.sourceName || null,
    sourceKind: t.sourceKind,
    isSample: t.isSample,
    deviceLayout,
    status: deriveStatus(ensured, t),
    loadedAt: new Date(ensured.loadedAt).toISOString(),
    firstScanAt: firstScanMs !== null ? new Date(firstScanMs).toISOString() : null,
    lastScanAt: lastScanMs !== null ? new Date(lastScanMs).toISOString() : null,
    firstCheckedAt: t.firstCheckedAt ? new Date(t.firstCheckedAt).toISOString() : ensured.metrc ? new Date(ensured.metrc.checkedAt).toISOString() : null,
    completedAt: t.completedAt ? new Date(t.completedAt).toISOString() : null,
    linesCount: summary.total,
    linesComplete: summary.complete,
    packagesExpected: summary.expected,
    packagesScanned: summary.scanned,
    unitsExpected,
    unitsScanned,
    wholesaleValue: hasWholesale ? Math.round(wholesaleSum * 100) / 100 : null,
    originLicenses,
    scanSources,
    metrcChecksCount: Math.max(t.metrcChecksCount, ensured.metrc ? 1 : 0),
    metrcPackagesChecked: recon.packagesChecked,
    metrcPackagesClean: recon.packagesClean,
    latestBadCount: recon.bad,
    latestWarnCount: recon.warn,
    issuesCaughtCounts,
    issuesResolved: t.issuesResolved || (totalIssueCount(issuesCaughtCounts) > 0 && recon.packagesChecked > 0 && recon.bad === 0),
    scanWarningsCount: t.scanWarningsCount,
    scanRejectsCount: t.scanRejectsCount,
    exportsCount: t.exportsCount,
    emailsSentCount: t.emailsSentCount,
    validationsCount: t.validationsCount,
    validationsFailedCount: t.validationsFailedCount,
    transfersSubmittedCount: Math.max(t.transfersSubmittedCount, Object.keys(ensured.metrcTransfers ?? {}).length),
    manifestNumbers,
  }
}

/** Fire-and-forget flush to `manifest-telemetry`. Never throws or blocks UX. */
export function sendManifestTelemetry(payload: ManifestTelemetryRequest): void {
  void (async () => {
    try {
      const headers = await authHeaders({ 'Content-Type': 'application/json' })
      await fetch('/.netlify/functions/manifest-telemetry', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        keepalive: true,
      })
    } catch {
      /* offline or telemetry unavailable; picker keeps working */
    }
  })()
}

export function flushOrderTelemetry(
  order: OrderState,
  deviceLayout: ManifestDeviceLayout,
  event?: ManifestClientEvent,
): void {
  sendManifestTelemetry({
    session: buildSessionSnapshot(order, deviceLayout),
    ...(event ? { event } : {}),
  })
}
