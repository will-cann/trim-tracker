/**
 * Wire contract and pure helpers for manifest picker visibility and outcome
 * reporting. Shared between the picker (`src/manifest/`), the main app's
 * Reports view (`src/components/Reports/`), and Netlify functions.
 */

export type ManifestSourceKind = 'pdf' | 'image' | 'csv' | 'paste' | 'sample'
export type ManifestDeviceLayout = 'phone' | 'laptop'
export type ManifestSessionStatus = 'picking' | 'checked' | 'validated' | 'exported' | 'emailed' | 'submitted'

export type ManifestEventType =
  | 'order_loaded'
  | 'scan_checkpoint'
  | 'reconcile_completed'
  | 't3csv_exported'
  | 't3csv_copied'
  | 'order_reset'
  | 'pick_list_parsed'
  | 'invoice_parsed'
  | 't3_status_checked'
  | 'packages_verified'
  | 'transfer_validated'
  | 'transfer_submitted'
  | 'manifest_emailed'

export interface ManifestIssueDef {
  key: ManifestIssueKey
  label: string
  group: 'reconciliation' | 'scan'
  severity: 'high' | 'medium'
}

export const MANIFEST_ISSUE_CATALOG = [
  // Three-way Metrc / Apex / Invoice catches before manifesting
  { key: 'wrong_lot', label: 'Wrong parent lot', group: 'reconciliation', severity: 'high' },
  { key: 'wrong_quantity', label: 'Wrong case quantity', group: 'reconciliation', severity: 'high' },
  { key: 'wrong_product', label: 'Wrong product or size', group: 'reconciliation', severity: 'high' },
  { key: 'lab_failed', label: 'Failed lab test', group: 'reconciliation', severity: 'high' },
  { key: 'wrong_license', label: 'Wrong origin licence', group: 'reconciliation', severity: 'high' },
  { key: 'blocked_in_metrc', label: 'On hold / not transferable', group: 'reconciliation', severity: 'high' },
  { key: 'not_found', label: 'Tag not found in Metrc', group: 'reconciliation', severity: 'high' },
  { key: 'units_mismatch', label: 'Line unit total mismatch', group: 'reconciliation', severity: 'high' },
  { key: 'invoice_mismatch', label: 'Invoice quantity mismatch', group: 'reconciliation', severity: 'high' },
  { key: 'lab_pending', label: 'Lab testing warning', group: 'reconciliation', severity: 'medium' },
  // Scan-time warehouse catches
  { key: 'unrecorded_tag', label: 'Outside Apex case range', group: 'scan', severity: 'medium' },
  { key: 'duplicate_scan', label: 'Duplicate case scan', group: 'scan', severity: 'medium' },
  { key: 'lot_tag_scanned', label: 'Lot tag scanned instead of case', group: 'scan', severity: 'medium' },
  { key: 'lucid_qr', label: 'Lucid Green QR scanned', group: 'scan', severity: 'medium' },
  { key: 'over_picked', label: 'Over-picked line', group: 'scan', severity: 'medium' },
  { key: 'off_list_case', label: 'Case not on pick list', group: 'scan', severity: 'high' },
] as const

export type ManifestIssueKey = (typeof MANIFEST_ISSUE_CATALOG)[number]['key']
export type ManifestIssueCounts = Partial<Record<ManifestIssueKey, number>>

export const MANIFEST_ISSUE_KEYS: readonly ManifestIssueKey[] = MANIFEST_ISSUE_CATALOG.map((i) => i.key)

const ISSUE_DEF_BY_KEY = new Map<string, (typeof MANIFEST_ISSUE_CATALOG)[number]>(
  MANIFEST_ISSUE_CATALOG.map((i) => [i.key, i]),
)

export function manifestIssueLabel(key: string): string {
  return ISSUE_DEF_BY_KEY.get(key)?.label ?? key.replace(/_/g, ' ')
}

export function manifestIssueDef(key: string) {
  return ISSUE_DEF_BY_KEY.get(key)
}

export type ManifestScanSources = Partial<Record<'camera' | 'manual' | 'usb' | 'recorded', number>>

export interface ManifestSessionSnapshot {
  id: string
  orderNumber: string | null
  buyer: string | null
  buyerLicense: string | null
  sourceName: string | null
  sourceKind: ManifestSourceKind
  isSample: boolean
  deviceLayout: ManifestDeviceLayout | null
  status: ManifestSessionStatus
  loadedAt: string
  firstScanAt: string | null
  lastScanAt: string | null
  firstCheckedAt: string | null
  completedAt: string | null
  linesCount: number
  linesComplete: number
  packagesExpected: number
  packagesScanned: number
  unitsExpected: number
  unitsScanned: number
  wholesaleValue: number | null
  originLicenses: string[]
  scanSources: ManifestScanSources
  metrcChecksCount: number
  metrcPackagesChecked: number
  metrcPackagesClean: number
  latestBadCount: number
  latestWarnCount: number
  issuesCaughtCounts: ManifestIssueCounts
  issuesResolved: boolean
  scanWarningsCount: number
  scanRejectsCount: number
  exportsCount: number
  emailsSentCount: number
  validationsCount: number
  validationsFailedCount: number
  transfersSubmittedCount: number
  manifestNumbers: string[]
}

export interface ManifestClientEvent {
  eventType: ManifestEventType
  orderNumber?: string | null
  licenseNumber?: string | null
  ok?: boolean
  durationMs?: number | null
  errorCode?: string | null
  details?: Record<string, unknown>
}

export interface ManifestTelemetryRequest {
  session?: ManifestSessionSnapshot
  event?: ManifestClientEvent
}

export interface ManifestAnalyticsSummary {
  ordersTotal: number
  ordersCompleted: number
  ordersWithMetrcCheck: number
  ordersWithIssuesCaught: number
  ordersWithIssuesResolved: number
  activePickers: number
  packagesExpected: number
  packagesScanned: number
  unitsScanned: number
  wholesaleValue: number
  metrcChecksTotal: number
  metrcPackagesChecked: number
  issuesCaughtTotal: number
  reconciliationIssuesTotal: number
  scanIssuesTotal: number
  exportsTotal: number
  emailsSentTotal: number
  validationsTotal: number
  validationsFailedTotal: number
  transfersSubmittedTotal: number
  /** Median seconds from first scan to completion (or last scan when exported/submitted). */
  medianPickSeconds: number | null
  /** Average scanned cases per active picking minute across timed orders. */
  casesPerMinute: number | null
  /** Server-side function calls in the window (captures activity even without client session rows). */
  functionEventsTotal: number
  lastActivityAt: string | null
}

export interface ManifestDailyPoint {
  date: string
  orders: number
  packages: number
  issuesCaught: number
  transfersSubmitted: number
  exports: number
}

export interface ManifestIssueBreakdownRow {
  key: string
  label: string
  group: 'reconciliation' | 'scan'
  severity: 'high' | 'medium'
  count: number
  ordersAffected: number
}

export interface ManifestPickerStat {
  userId: string | null
  name: string
  email: string | null
  orders: number
  completedOrders: number
  packagesScanned: number
  issuesCaught: number
  transfersSubmitted: number
  exports: number
  medianPickSeconds: number | null
  lastActiveAt: string
}

export interface ManifestSessionRow {
  id: string
  orderNumber: string | null
  buyer: string | null
  buyerLicense: string | null
  sourceKind: ManifestSourceKind
  isSample: boolean
  deviceLayout: ManifestDeviceLayout | null
  status: ManifestSessionStatus
  pickerName: string
  loadedAt: string
  completedAt: string | null
  pickSeconds: number | null
  linesCount: number
  linesComplete: number
  packagesExpected: number
  packagesScanned: number
  unitsScanned: number
  wholesaleValue: number | null
  metrcChecksCount: number
  issuesCaughtTotal: number
  issuesResolved: boolean
  issuesCaughtCounts: ManifestIssueCounts
  exportsCount: number
  emailsSentCount: number
  validationsCount: number
  transfersSubmittedCount: number
  manifestNumbers: string[]
}

export interface ManifestAnalyticsResponse {
  windowDays: number
  includeSamples: boolean
  migrationPending?: boolean
  summary: ManifestAnalyticsSummary
  daily: ManifestDailyPoint[]
  issuesByType: ManifestIssueBreakdownRow[]
  byPicker: ManifestPickerStat[]
  bySource: Array<{ kind: string; count: number }>
  byDevice: Array<{ layout: string; count: number }>
  byDelivery: Array<{ channel: string; count: number }>
  recentSessions: ManifestSessionRow[]
  recentEventCounts: Array<{ eventType: string; total: number; failed: number; lastAt: string }>
}

const STATUS_RANK: Record<ManifestSessionStatus, number> = {
  picking: 0,
  checked: 1,
  validated: 2,
  exported: 3,
  emailed: 4,
  submitted: 5,
}

export function higherSessionStatus(
  a: ManifestSessionStatus,
  b: ManifestSessionStatus,
): ManifestSessionStatus {
  return STATUS_RANK[b] > STATUS_RANK[a] ? b : a
}

/** High-water merge per issue key so resolving a bad case keeps the prevented-error count. */
export function mergeIssueCounts(
  prev: ManifestIssueCounts | null | undefined,
  next: ManifestIssueCounts | null | undefined,
): ManifestIssueCounts {
  const out: ManifestIssueCounts = {}
  for (const key of MANIFEST_ISSUE_KEYS) {
    const a = Math.max(0, Math.floor(Number(prev?.[key] ?? 0) || 0))
    const b = Math.max(0, Math.floor(Number(next?.[key] ?? 0) || 0))
    const m = Math.max(a, b)
    if (m > 0) out[key] = m
  }
  return out
}

export function totalIssueCount(counts: ManifestIssueCounts | null | undefined): number {
  if (!counts) return 0
  let sum = 0
  for (const key of MANIFEST_ISSUE_KEYS) {
    const n = Number(counts[key] ?? 0)
    if (Number.isFinite(n) && n > 0) sum += Math.floor(n)
  }
  return sum
}

export function reconciliationIssueCount(counts: ManifestIssueCounts | null | undefined): number {
  if (!counts) return 0
  let sum = 0
  for (const def of MANIFEST_ISSUE_CATALOG) {
    if (def.group !== 'reconciliation') continue
    const n = Number(counts[def.key] ?? 0)
    if (Number.isFinite(n) && n > 0) sum += Math.floor(n)
  }
  return sum
}

export function computeMedian(values: readonly number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b)
  if (!clean.length) return null
  const mid = Math.floor(clean.length / 2)
  return clean.length % 2 === 1 ? clean[mid] : Math.round((clean[mid - 1] + clean[mid]) / 2)
}

export const MANIFEST_SESSION_HEADER = 'x-manifest-session-id'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v.trim())
