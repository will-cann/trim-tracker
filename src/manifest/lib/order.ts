import type { OrderState, PackageRow, PickLine, Scan, ScanSource } from '../types'
import { guessLicenseKind, isMetrcTag, normalizeTag, TAG_HINT } from './metrc'
import { parseLucidCode } from './lucidGreen'
import { invoiceNumberFromOrder } from './pickList'
import { describeRecorded, hasRecorded, lineRecordsTag } from './recorded'
import type { LicenseDefaults } from './storage'

export const DEFAULT_ROUTE = "See Proper's separate trip plan for detailed directions."
export const TRANSFER_TYPES = ['Unaffiliated Transfer', 'Affiliated Transfer', 'Wholesale Manifest'] as const

function todayIso(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/**
 * Grouping key for `OrderState.licenseByProductType`.
 *
 * Apex puts both plain Whole Flower pre-rolls (cultivation) and Live Rosin
 * Infused Pre-Rolls (manufacturing) under `productType = "Whole Flower"`.
 * Splitting manufactured lines out of a cultivation-named productType keeps
 * the two licences separate so toggling one never moves cultivation packages
 * onto the manufacturing manifest (or vice versa).
 */
export function licenseGroupKey(line: PickLine): string {
  const base = line.productType.trim() || line.category.trim() || 'Other'
  if (
    guessLicenseKind(line.productType, line.category) === 'cultivation' &&
    guessLicenseKind(line.productType, line.category, line.productName) === 'manufacturing'
  ) {
    if (/pre-?\s?rolls?\b|preroll/i.test(`${line.category} ${line.productName}`) && /infused/i.test(line.productName)) {
      return 'Infused Pre-roll'
    }
    return `${base} (Manufacturing)`
  }
  return base
}

/** Resolves a line's origin licence, falling back to raw `productType` for orders saved in localStorage before `licenseGroupKey`. */
export function originLicenseForLine(state: OrderState, line: PickLine): string {
  return state.licenseByProductType[licenseGroupKey(line)] ?? state.licenseByProductType[line.productType] ?? ''
}

export function createOrderState(lines: PickLine[], sourceName: string, licenses: LicenseDefaults): OrderState {
  const licenseByProductType: Record<string, string> = {}
  for (const l of lines) {
    const key = licenseGroupKey(l)
    if (!(key in licenseByProductType)) {
      licenseByProductType[key] =
        guessLicenseKind(l.productType, l.category, l.productName) === 'manufacturing' ? licenses.manufacturing : licenses.cultivation
    }
  }
  const first = lines[0]
  return {
    loadedAt: Date.now(),
    sourceName,
    lines,
    scans: {},
    licenseByProductType,
    lineTotals: {},
    header: {
      recipientLicense: first?.buyerLicense ?? '',
      invoiceNumber: first ? invoiceNumberFromOrder(first.orderNumber) : '',
      deliveryDate: todayIso(),
      transferType: TRANSFER_TYPES[0],
      plannedRoute: DEFAULT_ROUTE,
      paymentTermDays: '30',
    },
  }
}

export type LineStatus = 'empty' | 'partial' | 'complete' | 'over'

export function lineStatus(line: PickLine, scans: Scan[] | undefined): LineStatus {
  const n = scans?.length ?? 0
  if (n === 0) return 'empty'
  if (n < line.packagesExpected) return 'partial'
  if (n === line.packagesExpected) return 'complete'
  return 'over'
}

/** tag -> lineIds it was scanned on (for cross-line duplicate detection) */
export function tagIndex(state: OrderState): Map<string, string[]> {
  const idx = new Map<string, string[]>()
  for (const [lineId, scans] of Object.entries(state.scans)) {
    for (const s of scans) {
      const list = idx.get(s.tag) ?? []
      list.push(lineId)
      idx.set(s.tag, list)
    }
  }
  return idx
}

export type ScanFailReason = 'invalid' | 'case-id' | 'lucid-id' | 'duplicate-here' | 'duplicate-elsewhere' | 'is-lot-tag'

/** The scan wasn't a Metrc tag at all (as opposed to a tag we won't accept here). */
export function isNotATag(reason: ScanFailReason | 'no-open-line'): boolean {
  return reason === 'invalid' || reason === 'case-id' || reason === 'lucid-id'
}

export type AddScanResult =
  | { ok: true; state: OrderState; warning?: string }
  | { ok: false; reason: ScanFailReason; detail?: string }

export function scanFailureMessage(reason: ScanFailReason | 'no-open-line', detail?: string): string {
  switch (reason) {
    case 'invalid':
      return `Not a Metrc tag. ${TAG_HINT}`
    case 'case-id':
      return "That's the CaseID label on the front. Scan the blue Metrc barcode on the side of the case."
    case 'lucid-id':
      return "That's a LucidID from a unit inside, not the case. Scan the blue Metrc barcode on the case."
    case 'duplicate-here':
      return 'Already scanned on this line.'
    case 'duplicate-elsewhere':
      return `Already scanned on another line${detail ? `: ${detail}` : ''}.`
    case 'is-lot-tag':
      return "That's the lot tag, not a case. Scan the case label."
    case 'no-open-line':
      return 'Every line is complete. Pick a line to add more, or review & export.'
  }
}

export function addScan(state: OrderState, lineId: string, raw: string, source: ScanSource): AddScanResult {
  // Before normalising: normalizeTag would flatten the QR's URL into letters.
  const lucid = parseLucidCode(raw)
  if (lucid) return { ok: false, reason: lucid.kind === 'case' ? 'case-id' : 'lucid-id', detail: lucid.id }

  const tag = normalizeTag(raw)
  if (!isMetrcTag(tag)) return { ok: false, reason: 'invalid' }

  const line = state.lines.find((l) => l.id === lineId)
  if (!line) return { ok: false, reason: 'invalid' }
  if (line.lotTag === tag) return { ok: false, reason: 'is-lot-tag' }

  const here = state.scans[lineId] ?? []
  if (here.some((s) => s.tag === tag)) return { ok: false, reason: 'duplicate-here' }

  const elsewhere = tagIndex(state).get(tag)
  if (elsewhere?.length) {
    const other = state.lines.find((l) => l.id === elsewhere[0])
    return { ok: false, reason: 'duplicate-elsewhere', detail: other?.productName }
  }

  const next: OrderState = {
    ...state,
    scans: { ...state.scans, [lineId]: [...here, { tag, at: Date.now(), source }] },
  }
  const warnings: string[] = []
  if (here.length + 1 > line.packagesExpected) {
    warnings.push(`That's ${here.length + 1} packages on a line that expects ${line.packagesExpected}.`)
  }
  // Apex has the tags (or tag range) this line was packed into; a case from
  // outside that set is probably the right product from the wrong lot.
  if (hasRecorded(line) && !lineRecordsTag(line, tag)) {
    warnings.push(`Not among the cases Apex recorded for this line (${describeRecorded(line)}). Check the case.`)
  }
  return { ok: true, state: next, warning: warnings.length ? warnings.join(' ') : undefined }
}

export function removeScan(state: OrderState, lineId: string, tag: string): OrderState {
  return { ...state, scans: { ...state.scans, [lineId]: (state.scans[lineId] ?? []).filter((s) => s.tag !== tag) } }
}

export function clearLine(state: OrderState, lineId: string): OrderState {
  const scans = { ...state.scans }
  delete scans[lineId]
  return { ...state, scans }
}

/** Pull tags Apex already had in Note / Metrc Package ID into scans (source: recorded). */
export function importRecordedTags(state: OrderState, lineId?: string): { state: OrderState; added: number } {
  let s = state
  let added = 0
  for (const line of state.lines) {
    if (lineId && line.id !== lineId) continue
    for (const tag of line.recordedTags) {
      const r = addScan(s, line.id, tag, 'recorded')
      if (r.ok) {
        s = r.state
        added++
      }
    }
  }
  return { state: s, added }
}

const WEIGHT_TO_GRAMS: Record<string, number> = {
  g: 1,
  gram: 1,
  grams: 1,
  mg: 0.001,
  kg: 1000,
  oz: 28.3495,
  lb: 453.592,
  lbs: 453.592,
}
const COUNT_UNITS = new Set(['ea', 'each', 'unit', 'units', 'pc', 'pcs', 'count', ''])

function parseMoneyInput(raw: string | undefined): number | null {
  if (!raw) return null
  const cleaned = raw.replace(/[$,\s]/g, '')
  if (!cleaned) return null
  const n = Number(cleaned)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function metrcGrossWeightG(state: OrderState, tag: string, fallbackUnits: number): number | null {
  const f = state.metrc?.byTag[tag]
  if (!f || f.state === 'not_found') return null
  if (f.unitWeight != null && f.unitWeight > 0) {
    const factor = WEIGHT_TO_GRAMS[(f.unitWeightUnit ?? '').toLowerCase()]
    if (factor !== undefined) {
      const qty = f.quantity != null && COUNT_UNITS.has((f.unit ?? '').toLowerCase()) ? f.quantity : fallbackUnits
      return Math.round(f.unitWeight * factor * qty * 1000) / 1000
    }
  }
  if (f.quantity != null && f.quantity > 0) {
    const factor = WEIGHT_TO_GRAMS[(f.unit ?? '').toLowerCase()]
    if (factor !== undefined) return Math.round(f.quantity * factor * 1000) / 1000
  }
  return null
}

export function buildPackageRows(state: OrderState): PackageRow[] {
  const rows: PackageRow[] = []
  for (const line of state.lines) {
    const scans = state.scans[line.id] ?? []
    const total = parseMoneyInput(state.lineTotals[line.id])
    const price = total !== null && scans.length > 0 ? Math.round((total / scans.length) * 100) / 100 : null
    const originLicense = originLicenseForLine(state, line)
    for (const s of scans) {
      const grossWeightG =
        line.unitWeightG !== null
          ? Math.round(line.unitWeightG * line.unitsPerPackage * 1000) / 1000
          : metrcGrossWeightG(state, s.tag, line.unitsPerPackage)
      rows.push({
        lineId: line.id,
        originLicense,
        tag: s.tag,
        productName: line.productName,
        units: line.unitsPerPackage,
        grossWeightG,
        wholesalePrice: price,
      })
    }
  }
  return rows
}

export interface OrderSummary {
  expected: number
  scanned: number
  complete: number
  total: number
  issues: string[]
}

export function summarize(state: OrderState): OrderSummary {
  let expected = 0
  let scanned = 0
  let complete = 0
  const issues: string[] = []
  for (const l of state.lines) {
    const st = lineStatus(l, state.scans[l.id])
    expected += l.packagesExpected
    scanned += state.scans[l.id]?.length ?? 0
    if (st === 'complete') complete++
    if (st === 'partial' || st === 'empty') issues.push(`${l.productName}: ${state.scans[l.id]?.length ?? 0} of ${l.packagesExpected} scanned`)
    if (st === 'over') issues.push(`${l.productName}: ${state.scans[l.id]?.length} scanned, expected ${l.packagesExpected}`)
  }
  return { expected, scanned, complete, total: state.lines.length, issues }
}
