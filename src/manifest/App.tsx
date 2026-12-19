import { useCallback, useEffect, useRef, useState } from 'react'
import { LoadScreen, type LoadedExtras } from './components/LoadScreen'
import { PickListScreen } from './components/PickListScreen'
import { ScanSheet } from './components/ScanSheet'
import { ScanAnySheet } from './components/ScanAnySheet'
import { ReviewScreen } from './components/ReviewScreen'
import { SettingsScreen } from './components/SettingsScreen'
import { DesktopLayout } from './components/desktop/DesktopLayout'
import { useLayoutMode } from './lib/layout'
import {
  addScan,
  createOrderState,
  importRecordedTags,
  lineStatus,
  removeScan,
  scanFailureMessage,
  type AddScanResult,
  type ScanFailReason,
} from './lib/order'
import { mergeFacts } from './lib/scanFirst'
import { reconcileOrder } from './lib/reconcile'
import { setActiveManifestSessionId } from './lib/authToken'
import {
  ensureOrderTelemetry,
  flushOrderTelemetry,
  recordDeliveryOutcome,
  recordMetrcCheck,
  recordScanReject,
  recordScanWarning,
} from './lib/telemetry'
import {
  loadEmail,
  loadLayoutPreference,
  loadLicenses,
  loadOrder,
  loadTransporter,
  loadVaultWalk,
  saveEmail,
  saveLayoutPreference,
  saveLicenses,
  saveOrder,
  saveTransporter,
  saveVaultWalk,
  type EmailSettings,
  type LayoutPreference,
  type LicenseDefaults,
} from './lib/storage'
import { sortByVaultOrder, type VaultWalk } from './lib/vaultOrder'
import type { DestinationHeader, MetrcSnapshot, MetrcTransferRecord, OrderState, PickLine, ScanSource, TransporterProfile } from './types'

type View =
  | { kind: 'load' }
  | { kind: 'pick' }
  | { kind: 'scan'; lineId: string }
  | { kind: 'scan-any' }
  | { kind: 'review' }
  | { kind: 'settings'; from: View }

export default function App() {
  const [order, setOrder] = useState<OrderState | null>(() => {
    const saved = loadOrder()
    return saved ? ensureOrderTelemetry(saved) : null
  })
  // Scan-first lookups resolve asynchronously; they add to the order as it is then.
  const orderRef = useRef(order)
  useEffect(() => {
    orderRef.current = order
    setActiveManifestSessionId(order?.telemetry?.sessionId ?? null)
  }, [order])
  const [transporter, setTransporter] = useState<TransporterProfile>(() => loadTransporter())
  const [licenses, setLicenses] = useState<LicenseDefaults>(() => loadLicenses())
  const [email, setEmail] = useState<EmailSettings>(() => loadEmail())
  const [layoutPref, setLayoutPref] = useState<LayoutPreference>(() => loadLayoutPreference())
  const [vaultWalk, setVaultWalk] = useState<VaultWalk>(() => loadVaultWalk())
  const [view, setView] = useState<View>(() => (loadOrder() ? { kind: 'pick' } : { kind: 'load' }))
  const layout = useLayoutMode(layoutPref)
  const layoutRef = useRef(layout)
  useEffect(() => {
    layoutRef.current = layout
  }, [layout])

  // Debounced checkpoint so in-progress scans appear in the DB without one POST per barcode.
  const scanCount = order ? Object.values(order.scans).reduce((n, list) => n + list.length, 0) : 0
  const lastFlushedScanRef = useRef<{ sessionId: string; count: number }>({ sessionId: '', count: 0 })
  useEffect(() => {
    const sid = order?.telemetry?.sessionId
    if (!order || !sid || scanCount === 0) return
    if (lastFlushedScanRef.current.sessionId === sid && lastFlushedScanRef.current.count === scanCount) return
    const timer = setTimeout(() => {
      const latest = orderRef.current
      if (!latest || latest.telemetry?.sessionId !== sid) return
      lastFlushedScanRef.current = { sessionId: sid, count: scanCount }
      flushOrderTelemetry(latest, layoutRef.current)
    }, 2500)
    return () => clearTimeout(timer)
  }, [order, scanCount])

  useEffect(() => saveOrder(order), [order])
  useEffect(() => saveTransporter(transporter), [transporter])
  useEffect(() => saveLicenses(licenses), [licenses])
  useEffect(() => saveEmail(email), [email])
  useEffect(() => saveLayoutPreference(layoutPref), [layoutPref])
  useEffect(() => saveVaultWalk(vaultWalk), [vaultWalk])
  const onEmail = (e: Partial<EmailSettings>) => setEmail((p) => ({ ...p, ...e }))
  // A new walk re-sorts the loaded list in place; scans are keyed by line id, so they stay put.
  const onVaultWalk = (w: VaultWalk) => {
    setVaultWalk(w)
    setOrder((s) => (s ? { ...s, lines: sortByVaultOrder(s.lines, w) } : s))
  }
  const onTransporter = (t: Partial<TransporterProfile>) => setTransporter((p) => ({ ...p, ...t }))
  const onLicenses = (l: Partial<LicenseDefaults>) => setLicenses((p) => ({ ...p, ...l }))

  const update = useCallback((fn: (s: OrderState) => OrderState) => {
    setOrder((s) => (s ? fn(s) : s))
  }, [])

  const onScanReject = useCallback((reason: ScanFailReason | 'no-open-line' | 'off-list-case') => {
    update((s) => recordScanReject(s, reason))
  }, [update])

  const onMetrcSnapshot = useCallback((metrc: MetrcSnapshot) => {
    setOrder((s) => {
      if (!s) return s
      const withMetrc = { ...s, metrc }
      const recon = reconcileOrder(withMetrc)
      const next = recordMetrcCheck(withMetrc, recon, metrc.checkedAt)
      flushOrderTelemetry(next, layoutRef.current, {
        eventType: 'reconcile_completed',
        details: {
          packagesChecked: recon.packagesChecked,
          packagesClean: recon.packagesClean,
          bad: recon.bad,
          warn: recon.warn,
          allClear: recon.allClear,
        },
      })
      return next
    })
  }, [])

  const onTransferRecorded = useCallback((license: string, record: Omit<MetrcTransferRecord, 'submittedAt'>) => {
    setOrder((s) => {
      if (!s) return s
      const now = Date.now()
      const withTransfer: OrderState = {
        ...s,
        metrcTransfers: { ...s.metrcTransfers, [license]: { ...record, submittedAt: now } },
      }
      const next = recordDeliveryOutcome(withTransfer, 'submit', now)
      flushOrderTelemetry(next, layoutRef.current)
      return next
    })
  }, [])

  const onValidationResult = useCallback((_license: string, ok: boolean) => {
    setOrder((s) => {
      if (!s) return s
      const next = recordDeliveryOutcome(s, ok ? 'validate_ok' : 'validate_fail')
      flushOrderTelemetry(next, layoutRef.current)
      return next
    })
  }, [])

  const onExported = useCallback((kind: 'download' | 'copy', fileCount: number, license?: string) => {
    setOrder((s) => {
      if (!s) return s
      const next = recordDeliveryOutcome(s, 'export')
      flushOrderTelemetry(next, layoutRef.current, {
        eventType: kind === 'download' ? 't3csv_exported' : 't3csv_copied',
        licenseNumber: license ?? null,
        details: { fileCount },
      })
      return next
    })
  }, [])

  const onEmailSent = useCallback((_fileCount: number) => {
    setOrder((s) => {
      if (!s) return s
      const next = recordDeliveryOutcome(s, 'email')
      flushOrderTelemetry(next, layoutRef.current)
      return next
    })
  }, [])

  // Returns the outcome synchronously (for the toast) but applies it as a
  // functional update so a facts merge queued just before isn't lost.
  const assignScan = (lineId: string, raw: string, source: ScanSource): AddScanResult => {
    const current = orderRef.current
    if (!current) return { ok: false, reason: 'invalid' }
    const r = addScan(current, lineId, raw, source)
    if (r.ok) {
      const tracked = recordScanWarning(r.state, r.warning)
      orderRef.current = tracked
      setOrder((s) => {
        if (!s) return s
        const again = addScan(s, lineId, raw, source)
        return again.ok ? recordScanWarning(again.state, again.warning) : s
      })
    } else {
      onScanReject(r.reason)
    }
    return r
  }

  const onLoaded = (lines: PickLine[], sourceName: string, extras?: LoadedExtras) => {
    const base = createOrderState(lines, sourceName, licenses)
    const withTotals = extras?.lineTotals ? { ...base, lineTotals: { ...base.lineTotals, ...extras.lineTotals } } : base
    const state = ensureOrderTelemetry(withTotals, extras?.sourceKind)
    setActiveManifestSessionId(state.telemetry!.sessionId)
    lastFlushedScanRef.current = { sessionId: state.telemetry!.sessionId, count: 0 }
    setOrder(state)
    setView({ kind: 'pick' })
    flushOrderTelemetry(state, layoutRef.current, {
      eventType: 'order_loaded',
      details: {
        sourceKind: state.telemetry!.sourceKind,
        isSample: state.telemetry!.isSample,
        linesCount: state.lines.length,
        packagesExpected: state.lines.reduce((n, l) => n + l.packagesExpected, 0),
      },
    })
  }

  const reset = () => {
    if (order && Object.values(order.scans).some((s) => s.length) && !window.confirm('Clear this order and all scans?')) return
    if (order) {
      flushOrderTelemetry(order, layoutRef.current, { eventType: 'order_reset' })
    }
    setActiveManifestSessionId(null)
    setOrder(null)
    setView({ kind: 'load' })
  }

  if (layout === 'laptop') {
    return (
      <DesktopLayout
        order={order}
        transporter={transporter}
        licenses={licenses}
        email={email}
        layoutPref={layoutPref}
        vaultWalk={vaultWalk}
        onLayoutPref={setLayoutPref}
        onVaultWalk={onVaultWalk}
        setOrder={setOrder}
        update={update}
        onTransporter={onTransporter}
        onLicenses={onLicenses}
        onEmail={onEmail}
        onLoaded={onLoaded}
        onReset={reset}
        onScanReject={onScanReject}
        onMetrcSnapshot={onMetrcSnapshot}
        onTransferRecorded={onTransferRecorded}
        onValidationResult={onValidationResult}
        onExported={onExported}
        onEmailSent={onEmailSent}
      />
    )
  }

  if (view.kind === 'settings') {
    return (
      <SettingsScreen
        transporter={transporter}
        licenses={licenses}
        email={email}
        layoutPref={layoutPref}
        vaultWalk={vaultWalk}
        order={order}
        onTransporter={onTransporter}
        onLicenses={onLicenses}
        onEmail={onEmail}
        onLayoutPref={setLayoutPref}
        onVaultWalk={onVaultWalk}
        onReset={reset}
        onBack={() => setView(order ? view.from : { kind: 'load' })}
      />
    )
  }

  if (!order || view.kind === 'load') {
    return <LoadScreen vaultWalk={vaultWalk} onLoaded={onLoaded} onSettings={() => setView({ kind: 'settings', from: { kind: 'load' } })} />
  }

  const scanLine = view.kind === 'scan' ? order.lines.find((l) => l.id === view.lineId) : undefined
  if (view.kind === 'scan' && scanLine) {
    const line = scanLine
    const idx = order.lines.indexOf(line)
    const nextIncomplete = order.lines.slice(idx + 1).concat(order.lines.slice(0, idx)).find((l) => lineStatus(l, order.scans[l.id]) !== 'complete')

    return (
      <ScanSheet
        order={order}
        line={line}
        onScan={(raw: string, source: ScanSource) => {
          const r = addScan(order, line.id, raw, source)
          if (!r.ok) {
            onScanReject(r.reason)
            return { ok: false, message: scanFailureMessage(r.reason, r.detail), tone: 'red' as const }
          }
          setOrder(recordScanWarning(r.state, r.warning))
          const n = r.state.scans[line.id].length
          return r.warning
            ? { ok: true, message: r.warning, tone: 'amber' as const }
            : { ok: true, message: n === line.packagesExpected ? `Line complete: ${n} of ${line.packagesExpected}` : `${n} of ${line.packagesExpected}`, tone: 'green' as const }
        }}
        onRemove={(tag) => update((s) => removeScan(s, line.id, tag))}
        onImportRecorded={() => update((s) => importRecordedTags(s, line.id).state)}
        onNextLine={nextIncomplete ? () => setView({ kind: 'scan', lineId: nextIncomplete.id }) : null}
        onBack={() => setView({ kind: 'pick' })}
      />
    )
  }

  if (view.kind === 'scan-any') {
    return (
      <ScanAnySheet
        order={order}
        onAssign={assignScan}
        onScanReject={onScanReject}
        onFacts={(facts, mode) => update((s) => mergeFacts(s, facts, mode))}
        onOpenLine={(lineId) => setView({ kind: 'scan', lineId })}
        onReview={() => setView({ kind: 'review' })}
        onBack={() => setView({ kind: 'pick' })}
      />
    )
  }

  if (view.kind === 'review') {
    return (
      <ReviewScreen
        order={order}
        transporter={transporter}
        licenses={licenses}
        email={email}
        onHeader={(h: Partial<DestinationHeader>) => update((s) => ({ ...s, header: { ...s.header, ...h } }))}
        onLicenseForType={(pt, lic) => update((s) => ({ ...s, licenseByProductType: { ...s.licenseByProductType, [pt]: lic } }))}
        onLineTotal={(id, v) => update((s) => ({ ...s, lineTotals: { ...s.lineTotals, [id]: v } }))}
        onLineTotals={(totals) => update((s) => ({ ...s, lineTotals: { ...s.lineTotals, ...totals } }))}
        onInvoiceLines={(lines) => update((s) => ({ ...s, invoiceLines: { ...s.invoiceLines, ...lines } }))}
        onMetrcSnapshot={onMetrcSnapshot}
        onTransferRecorded={onTransferRecorded}
        onValidationResult={onValidationResult}
        onExported={onExported}
        onEmailSent={onEmailSent}
        onEmail={onEmail}
        onEditTransporter={() => setView({ kind: 'settings', from: { kind: 'review' } })}
        onBack={() => setView({ kind: 'pick' })}
      />
    )
  }

  return (
    <PickListScreen
      order={order}
      onOpenLine={(lineId) => setView({ kind: 'scan', lineId })}
      onScanAny={() => setView({ kind: 'scan-any' })}
      onReview={() => setView({ kind: 'review' })}
      onImportRecorded={() => update((s) => importRecordedTags(s).state)}
      onReset={reset}
      onSettings={() => setView({ kind: 'settings', from: { kind: 'pick' } })}
    />
  )
}