import { describe, it, expect } from 'vitest'
import { createOrderState, addScan } from '../lib/order'
import { reconcileOrder } from '../lib/reconcile'
import {
  buildSessionSnapshot,
  ensureOrderTelemetry,
  extractReconciliationIssues,
  recordDeliveryOutcome,
  recordMetrcCheck,
  recordScanReject,
  recordScanWarning,
} from '../lib/telemetry'
import { SAMPLE_PICKLIST_NAME } from '../sample/proper4934'
import type { OrderState, PickLine } from '../types'
import type { T3PackageFacts } from '../../../shared/manifest/t3'

const LOT_A = '1A40C0300000B56000108430'
const LOT_WRONG = '1A40C0300000B56000999999'
const TAG_1 = '1A40C0300000B56000146121'
const TAG_2 = '1A40C0300000B56000146122'
const TAG_3 = '1A40C0300000B56000146123'

function makeLine(overrides: Partial<PickLine> = {}): PickLine {
  return {
    id: 'l1',
    orderNumber: 'Proper-5718',
    brand: 'Proper Cannabis',
    category: 'Carts & Vapes',
    productType: 'Cartridge',
    productName: 'Proper - Sauce+ - 1g - Skywalker OG',
    lotLabel: `Skywalker OG #${LOT_A}`,
    lotTag: LOT_A,
    packagesExpected: 2,
    unitsPerPackage: 12,
    totalUnits: 24,
    unitWeightG: 1,
    buyer: 'Key MO - Richmond Heights',
    buyerLicense: 'DIS000114',
    buyerAddress: '1026 S. Brentwood Blvd.',
    potency: '86.38% THC',
    recordedTags: [],
    recordedRanges: [{ from: '146121', to: '146122' }],
    ...overrides,
  }
}

function makeOrder(lines: PickLine[] = [makeLine()], sourceName = 'Proper-5718.pdf'): OrderState {
  const base = createOrderState(lines, sourceName, { cultivation: 'CUL000030', manufacturing: 'MAN000043' })
  return ensureOrderTelemetry(base, sourceName === SAMPLE_PICKLIST_NAME ? 'sample' : 'pdf')
}

describe('manifest picker client telemetry', () => {
  it('extracts per-category Metrc and invoice catches from reconciliation', () => {
    let order = makeOrder()
    const r1 = addScan(order, 'l1', TAG_1, 'camera')
    if (!r1.ok) throw new Error('expected ok')
    order = r1.state
    const r2 = addScan(order, 'l1', TAG_2, 'usb')
    if (!r2.ok) throw new Error('expected ok')
    order = r2.state

    const facts1: T3PackageFacts = {
      tag: TAG_1,
      state: 'other_license',
      licenseNumber: 'CUL000030',
      itemName: 'Proper - Sauce+ - 0.5g - Different Strain',
      quantity: 10,
      unit: 'Each',
      sourcePackageLabels: [LOT_WRONG],
      labTestingState: 'TestFailed',
    }
    const facts2: T3PackageFacts = {
      tag: TAG_2,
      state: 'not_found',
    }

    order = {
      ...order,
      invoiceLines: { l1: { description: 'Skywalker OG', quantity: 20, total: 360 } },
      metrc: { checkedAt: Date.now(), mode: 'read-only', byTag: { [TAG_1]: facts1, [TAG_2]: facts2 } },
    }

    const recon = reconcileOrder(order)
    const issues = extractReconciliationIssues(recon)
    expect(issues).toMatchObject({
      wrong_license: 1,
      not_found: 1,
      wrong_lot: 1,
      wrong_quantity: 1,
      wrong_product: 1,
      lab_failed: 1,
      invoice_mismatch: 1,
    })
  })

  it('preserves caught issues and marks issuesResolved when a bad case is fixed and re-checked clean', () => {
    let order = makeOrder([makeLine({ packagesExpected: 1, totalUnits: 12 })])
    const scan1 = addScan(order, 'l1', TAG_1, 'camera')
    if (!scan1.ok) throw new Error('expected ok')
    order = scan1.state

    // First check catches a wrong lot
    order = {
      ...order,
      metrc: {
        checkedAt: 1_700_000_001_000,
        mode: 'live',
        byTag: {
          [TAG_1]: {
            tag: TAG_1,
            state: 'eligible',
            itemName: 'Proper - Sauce+ - 1g - Skywalker OG',
            quantity: 12,
            unit: 'Each',
            sourcePackageLabels: [LOT_WRONG],
            labTestingState: 'TestPassed',
          },
        },
      },
    }
    order = recordMetrcCheck(order, reconcileOrder(order), 1_700_000_001_000)
    expect(order.telemetry?.issuesCaughtCounts.wrong_lot).toBe(1)
    expect(order.telemetry?.issuesResolved).toBe(false)

    // Picker swaps to the right case and re-checks clean
    order = {
      ...order,
      scans: { l1: [{ tag: TAG_2, at: 1_700_000_005_000, source: 'camera' }] },
      metrc: {
        checkedAt: 1_700_000_006_000,
        mode: 'live',
        byTag: {
          [TAG_2]: {
            tag: TAG_2,
            state: 'eligible',
            itemName: 'Proper - Sauce+ - 1g - Skywalker OG',
            quantity: 12,
            unit: 'Each',
            sourcePackageLabels: [LOT_A],
            labTestingState: 'TestPassed',
          },
        },
      },
    }
    order = recordMetrcCheck(order, reconcileOrder(order), 1_700_000_006_000)
    expect(order.telemetry?.metrcChecksCount).toBe(2)
    expect(order.telemetry?.issuesCaughtCounts.wrong_lot).toBe(1)
    expect(order.telemetry?.issuesResolved).toBe(true)

    const snap = buildSessionSnapshot(order, 'phone')
    expect(snap.issuesCaughtCounts.wrong_lot).toBe(1)
    expect(snap.issuesResolved).toBe(true)
    expect(snap.latestBadCount).toBe(0)
    expect(snap.status).toBe('checked')
  })

  it('tracks scan-time catches (Lucid QR, duplicates, lot tag, unrecorded range, over-pick)', () => {
    let order = makeOrder([makeLine({ packagesExpected: 1, totalUnits: 12 })])
    order = recordScanReject(order, 'case-id')
    order = recordScanReject(order, 'duplicate-here')
    order = recordScanReject(order, 'is-lot-tag')
    order = recordScanReject(order, 'off-list-case')

    const r1 = addScan(order, 'l1', TAG_3, 'camera')
    if (!r1.ok) throw new Error('expected ok')
    order = recordScanWarning(r1.state, r1.warning)

    const r2 = addScan(order, 'l1', TAG_1, 'camera')
    if (!r2.ok) throw new Error('expected ok')
    order = recordScanWarning(r2.state, r2.warning)

    expect(order.telemetry?.scanRejectsCount).toBe(3)
    expect(order.telemetry?.scanWarningsCount).toBe(3)
    expect(order.telemetry?.issuesCaughtCounts).toMatchObject({
      lucid_qr: 1,
      duplicate_scan: 1,
      lot_tag_scanned: 1,
      off_list_case: 1,
      unrecorded_tag: 1,
      over_picked: 1,
    })
  })

  it('builds a complete snapshot with wholesale value, scan sources, delivery outcomes and sample flag', () => {
    let order = makeOrder([makeLine({ packagesExpected: 2, totalUnits: 24 })])
    order = {
      ...order,
      lineTotals: { l1: '$360.00' },
      scans: {
        l1: [
          { tag: TAG_1, at: 1_700_000_010_000, source: 'camera' },
          { tag: TAG_2, at: 1_700_000_070_000, source: 'usb' },
        ],
      },
      metrcTransfers: {
        MAN000043: { manifestNumber: '0002077929', transferId: 11, submittedAt: 1_700_000_100_000, mode: 'live' },
      },
    }
    order = recordDeliveryOutcome(order, 'validate_ok')
    order = recordDeliveryOutcome(order, 'export', 1_700_000_090_000)
    order = recordDeliveryOutcome(order, 'submit', 1_700_000_100_000)

    const snap = buildSessionSnapshot(order, 'laptop')
    expect(snap.isSample).toBe(false)
    expect(snap.sourceKind).toBe('pdf')
    expect(snap.deviceLayout).toBe('laptop')
    expect(snap.status).toBe('submitted')
    expect(snap.wholesaleValue).toBe(360)
    expect(snap.scanSources).toEqual({ camera: 1, usb: 1 })
    expect(snap.firstScanAt).toBe(new Date(1_700_000_010_000).toISOString())
    expect(snap.lastScanAt).toBe(new Date(1_700_000_070_000).toISOString())
    expect(snap.completedAt).toBe(new Date(1_700_000_090_000).toISOString())
    expect(snap.manifestNumbers).toEqual(['0002077929'])
    expect(snap.exportsCount).toBe(1)
    expect(snap.validationsCount).toBe(1)
    expect(snap.transfersSubmittedCount).toBe(1)

    const sampleSnap = buildSessionSnapshot(makeOrder([makeLine()], SAMPLE_PICKLIST_NAME), 'phone')
    expect(sampleSnap.isSample).toBe(true)
    expect(sampleSnap.sourceKind).toBe('sample')
  })
})
