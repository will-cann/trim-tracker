import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCheck, Download, RefreshCw } from 'lucide-react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { apiService } from '../../services/apiService';
import type {
    ManifestAnalyticsResponse,
    ManifestPickerStat,
    ManifestSessionRow,
} from '../../../shared/manifest/telemetry';
import { DataTable, EmptyState } from '../ui';
import type { Column } from '../ui';
import { ErrorRetry } from '../ErrorRetry';
import { StatTile } from './StatTile';
import { buildManifestOutcomesCsv, formatDuration, formatMoney, formatSnapshotDate } from './format';
import { CHART_ACCENT, CHART_CHROME, CHART_TOOLTIP_STYLE } from '../../lib/chartColors';

const WINDOW_OPTIONS = [
    { days: 7, label: 'Last 7 days' },
    { days: 30, label: 'Last 30 days' },
    { days: 90, label: 'Last 90 days' },
    { days: 365, label: 'Last 12 months' },
];

const SOURCE_LABELS: Record<string, string> = {
    pdf: 'Apex invoice PDF',
    image: 'Phone photo',
    csv: 'CSV export',
    paste: 'Pasted text',
    sample: 'Sample order',
};

const DEVICE_LABELS: Record<string, string> = {
    phone: 'Phone / camera',
    laptop: 'Laptop / USB scanner',
    unknown: 'Unspecified',
};

const DELIVERY_LABELS: Record<string, string> = {
    metrc_submit: 'Submitted to Metrc',
    metrc_validate: 'Validated in Metrc',
    t3csv_export: 'Exported .t3csv',
    email: 'Emailed transfer files',
};

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
    submitted: { label: 'Submitted', color: '#1A7A42' },
    emailed: { label: 'Emailed', color: '#1C9EFF' },
    exported: { label: 'Exported', color: '#1C9EFF' },
    validated: { label: 'Validated', color: '#3BB570' },
    checked: { label: 'Checked', color: '#FA9E52' },
    picking: { label: 'Picking', color: '#737373' },
};

const EVENT_LABELS: Record<string, string> = {
    pick_list_parsed: 'PDF/photo pick lists read',
    invoice_parsed: 'Invoices read',
    packages_verified: 'Metrc package checks',
    transfer_validated: 'Metrc dry-run validations',
    transfer_submitted: 'Metrc transfers submitted',
    manifest_emailed: 'Transfer emails sent',
    t3_status_checked: 'T3 connection checks',
    order_loaded: 'Orders loaded',
    reconcile_completed: 'Reconciliations run',
    t3csv_exported: '.t3csv files exported',
    t3csv_copied: '.t3csv files copied',
    order_reset: 'Orders cleared',
};

function downloadCsv(filename: string, content: string) {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

/**
 * Manifest picker visibility and outcome reporting: orders picked, cases and
 * wholesale value moved, errors caught before manifesting, pick speed,
 * per-picker adoption, recent orders, and server-side function call totals.
 */
export const ManifestOutcomes: React.FC = () => {
    const [days, setDays] = useState(30);
    const [includeSamples, setIncludeSamples] = useState(false);
    const [data, setData] = useState<ManifestAnalyticsResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const hasData = useRef(false);

    const load = useCallback(async () => {
        if (hasData.current) setRefreshing(true);
        else setLoading(true);
        setError(null);
        try {
            const res = await apiService.getManifestAnalytics({ days, includeSamples });
            setData(res);
            hasData.current = true;
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Failed to load manifest analytics');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [days, includeSamples]);

    useEffect(() => {
        void load();
    }, [load]);

    const handleExportCsv = () => {
        if (!data) return;
        const stamp = new Date().toISOString().slice(0, 10);
        downloadCsv(`manifest-outcomes-${data.windowDays}d-${stamp}.csv`, buildManifestOutcomesCsv(data));
    };

    const toolbar = (
        <div className="report-toolbar">
            <div className="report-toolbar-status">
                {data?.summary.lastActivityAt ? (
                    <>
                        <span className="report-toolbar-dot" />
                        <span>
                            Last activity <strong>{new Date(data.summary.lastActivityAt).toLocaleString()}</strong>
                            {data.summary.ordersTotal > 0 ? ` · ${data.summary.ordersTotal} order${data.summary.ordersTotal === 1 ? '' : 's'}` : ''}
                        </span>
                    </>
                ) : (
                    <span>No manifest picker activity in this window</span>
                )}
            </div>
            <div className="report-toolbar-actions">
                <label className="report-toolbar-count" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                        type="checkbox"
                        checked={includeSamples}
                        onChange={(e) => setIncludeSamples(e.target.checked)}
                    />
                    Include sample orders
                </label>
                <select
                    className="field-input report-toolbar-select"
                    value={days}
                    onChange={(e) => setDays(parseInt(e.target.value, 10))}
                    aria-label="Time window"
                >
                    {WINDOW_OPTIONS.map((o) => (
                        <option key={o.days} value={o.days}>
                            {o.label}
                        </option>
                    ))}
                </select>
                <button className="btn-ghost report-toolbar-btn" onClick={() => void load()} disabled={refreshing} title="Refresh manifest metrics">
                    <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} /> Refresh
                </button>
                {data && data.recentSessions.length > 0 && (
                    <button className="btn-ghost report-toolbar-btn" onClick={handleExportCsv} title="Download orders and outcomes as CSV">
                        <Download size={13} /> Export CSV
                    </button>
                )}
            </div>
        </div>
    );

    if (loading && !data) {
        return <div className="report-loading-block">Loading manifest picker outcomes…</div>;
    }

    if (error && !data) {
        return <ErrorRetry message={error} onRetry={() => void load()} />;
    }

    const summary = data?.summary;
    const isEmpty = !data || (data.summary.ordersTotal === 0 && data.summary.functionEventsTotal === 0);

    if (isEmpty) {
        return (
            <div className="report-section">
                {toolbar}
                {data?.migrationPending && (
                    <p className="report-inline-error">
                        Database migration pending: run <code>migrations/071_manifest_sessions.sql</code> on this database to enable manifest outcome tracking.
                    </p>
                )}
                {error && <p className="report-inline-error">{error}</p>}
                <div className="report-panel">
                    <EmptyState
                        icon={ClipboardCheck}
                        title={data?.migrationPending ? 'Manifest tracking table not migrated yet' : 'No manifest picker activity yet'}
                        description={
                            data?.migrationPending
                                ? 'Apply migrations/071_manifest_sessions.sql to start recording pick sessions, Metrc checks, and prevented errors.'
                                : `No orders or Metrc verification calls were recorded in the last ${days} days. Activity will appear here automatically as pickers load pick lists, scan cases, check packages in Metrc, and export or submit transfers on /manifest.`
                        }
                    />
                </div>
            </div>
        );
    }

    const chartDaily = data.daily.map((d) => ({
        ...d,
        label: formatSnapshotDate(d.date),
    }));

    const completionRate =
        summary!.ordersTotal > 0 ? Math.round((summary!.ordersCompleted / summary!.ordersTotal) * 100) : 0;
    const deliveredCount = summary!.transfersSubmittedTotal + summary!.exportsTotal + summary!.emailsSentTotal;

    return (
        <div className={`report-section${refreshing ? ' report-section--refreshing' : ''}`}>
            {toolbar}
            {error && <p className="report-inline-error">{error}</p>}

            <div className="report-stat-grid report-stat-grid--4">
                <StatTile
                    label="Orders picked"
                    value={summary!.ordersTotal.toLocaleString()}
                    accent="#3BB570"
                    hint={`${summary!.ordersCompleted} completed (${completionRate}%) · ${summary!.activePickers} picker${summary!.activePickers === 1 ? '' : 's'}`}
                    description="Non-sample orders loaded into the manifest picker during this window."
                />
                <StatTile
                    label="Cases scanned"
                    value={summary!.packagesScanned.toLocaleString()}
                    accent="#1C9EFF"
                    hint={[
                        `${summary!.unitsScanned.toLocaleString()} units`,
                        summary!.wholesaleValue > 0 ? formatMoney(summary!.wholesaleValue) : null,
                    ]
                        .filter(Boolean)
                        .join(' · ')}
                    description="Total Metrc case tags scanned across picked orders."
                />
                <StatTile
                    label="Issues caught"
                    value={summary!.issuesCaughtTotal.toLocaleString()}
                    accent={summary!.issuesCaughtTotal > 0 ? '#DF5B59' : '#3BB570'}
                    hint={
                        summary!.issuesCaughtTotal > 0
                            ? `${summary!.reconciliationIssuesTotal} Metrc/invoice · ${summary!.ordersWithIssuesResolved}/${summary!.ordersWithIssuesCaught} orders resolved`
                            : `${summary!.metrcChecksTotal} Metrc check${summary!.metrcChecksTotal === 1 ? '' : 's'} run`
                    }
                    description="Lot, quantity, product, lab, licence, invoice, and scan-time catches caught before manifesting."
                />
                <StatTile
                    label="Median pick time"
                    value={formatDuration(summary!.medianPickSeconds)}
                    accent="#FA9E52"
                    hint={[
                        summary!.casesPerMinute != null ? `${summary!.casesPerMinute} cases/min` : null,
                        deliveredCount > 0 ? `${summary!.transfersSubmittedTotal} submitted · ${summary!.exportsTotal + summary!.emailsSentTotal} exported` : null,
                    ]
                        .filter(Boolean)
                        .join(' · ') || `${summary!.validationsTotal} dry-run validation${summary!.validationsTotal === 1 ? '' : 's'}`}
                    description="Median time from first scan to order completion (export, email, or Metrc submit)."
                />
            </div>

            {chartDaily.length > 0 && (
                <div className="report-chart-grid">
                    <div className="report-panel">
                        <div className="report-panel-head">
                            <h3 className="report-panel-title">Daily orders & issues caught</h3>
                            <span className="report-panel-sub">orders picked vs catches prevented</span>
                        </div>
                        <div className="report-chart">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={chartDaily} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap="30%">
                                    <CartesianGrid stroke={CHART_CHROME.gridline} vertical={false} />
                                    <XAxis dataKey="label" tick={CHART_CHROME.axisTick} axisLine={false} tickLine={false} />
                                    <YAxis allowDecimals={false} tick={CHART_CHROME.axisTick} axisLine={false} tickLine={false} width={36} />
                                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} cursor={{ fill: 'rgba(0,0,0,0.03)' }} />
                                    <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
                                    <Bar dataKey="orders" name="Orders" fill="#3BB570" radius={[4, 4, 0, 0]} maxBarSize={32} />
                                    <Bar dataKey="issuesCaught" name="Issues caught" fill="#DF5B59" radius={[4, 4, 0, 0]} maxBarSize={32} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                    <div className="report-panel">
                        <div className="report-panel-head">
                            <h3 className="report-panel-title">Daily cases scanned</h3>
                            <span className="report-panel-sub">Metrc case tags per day</span>
                        </div>
                        <div className="report-chart">
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={chartDaily} margin={{ top: 8, right: 8, bottom: 0, left: -12 }} barCategoryGap="30%">
                                    <CartesianGrid stroke={CHART_CHROME.gridline} vertical={false} />
                                    <XAxis dataKey="label" tick={CHART_CHROME.axisTick} axisLine={false} tickLine={false} />
                                    <YAxis allowDecimals={false} tick={CHART_CHROME.axisTick} axisLine={false} tickLine={false} width={40} />
                                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} cursor={{ fill: 'rgba(0,0,0,0.03)' }} />
                                    <Bar dataKey="packages" name="Cases scanned" fill={CHART_ACCENT.trim} radius={[4, 4, 0, 0]} maxBarSize={36} />
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>
                </div>
            )}

            <div className="report-breakdown-grid">
                <div className="report-panel report-breakdown">
                    <div className="report-panel-head">
                        <h3 className="report-panel-title">Issues caught before manifesting</h3>
                        <span className="report-panel-sub">
                            {data.issuesByType.length
                                ? `${summary!.issuesCaughtTotal} total across ${summary!.ordersWithIssuesCaught} order${summary!.ordersWithIssuesCaught === 1 ? '' : 's'}`
                                : 'none caught yet'}
                        </span>
                    </div>
                    {data.issuesByType.length === 0 ? (
                        <p className="report-footnote" style={{ marginTop: 8 }}>
                            No mismatches or bad scans recorded in this window. When Metrc reconciliation or scan checks flag a wrong lot, quantity, product, lab failure, or off-range case, it appears here.
                        </p>
                    ) : (
                        <ul className="report-bars">
                            {(() => {
                                const max = Math.max(...data.issuesByType.map((i) => i.count), 1);
                                return data.issuesByType.map((issue) => (
                                    <li key={issue.key} className="report-bar-row">
                                        <span className="report-bar-label" title={`${issue.label} (${issue.ordersAffected} order${issue.ordersAffected === 1 ? '' : 's'})`}>
                                            {issue.label}
                                        </span>
                                        <span className="report-bar-track">
                                            <span
                                                className="report-bar-fill"
                                                style={{
                                                    width: `${Math.max(4, (issue.count / max) * 100)}%`,
                                                    background: issue.severity === 'high' ? '#DF5B59' : '#FA9E52',
                                                }}
                                            />
                                        </span>
                                        <span className="report-bar-value">{issue.count.toLocaleString()}</span>
                                        <span className="report-bar-delta" style={{ color: '#737373', fontSize: 11 }}>
                                            {issue.ordersAffected} ord
                                        </span>
                                    </li>
                                ));
                            })()}
                        </ul>
                    )}
                </div>

                <div className="report-panel report-breakdown">
                    <div className="report-panel-head">
                        <h3 className="report-panel-title">Workflow & delivery channels</h3>
                        <span className="report-panel-sub">how orders enter and leave</span>
                    </div>
                    {data.bySource.length === 0 && data.byDelivery.length === 0 ? (
                        <p className="report-footnote" style={{ marginTop: 8 }}>
                            No session channel data yet.
                        </p>
                    ) : (
                        <ul className="report-bars">
                            {(() => {
                                const items = [
                                    ...data.bySource.map((s) => ({
                                        key: `src:${s.kind}`,
                                        label: SOURCE_LABELS[s.kind] ?? s.kind,
                                        count: s.count,
                                        color: '#3BB570',
                                    })),
                                    ...data.byDevice.map((d) => ({
                                        key: `dev:${d.layout}`,
                                        label: DEVICE_LABELS[d.layout] ?? d.layout,
                                        count: d.count,
                                        color: '#1C9EFF',
                                    })),
                                    ...data.byDelivery.map((d) => ({
                                        key: `del:${d.channel}`,
                                        label: DELIVERY_LABELS[d.channel] ?? d.channel,
                                        count: d.count,
                                        color: '#FA9E52',
                                    })),
                                ];
                                const max = Math.max(...items.map((i) => i.count), 1);
                                return items.map((item) => (
                                    <li key={item.key} className="report-bar-row">
                                        <span className="report-bar-label">{item.label}</span>
                                        <span className="report-bar-track">
                                            <span
                                                className="report-bar-fill"
                                                style={{ width: `${Math.max(4, (item.count / max) * 100)}%`, background: item.color }}
                                            />
                                        </span>
                                        <span className="report-bar-value">{item.count.toLocaleString()}</span>
                                        <span className="report-bar-delta" />
                                    </li>
                                ));
                            })()}
                        </ul>
                    )}
                </div>
            </div>

            {data.byPicker.length > 0 && <PickerTable rows={data.byPicker} />}

            {data.recentSessions.length > 0 && <RecentSessionsTable rows={data.recentSessions} />}

            {data.recentEventCounts.length > 0 && (
                <div className="report-panel report-breakdown">
                    <div className="report-panel-head">
                        <h3 className="report-panel-title">Backend & milestone events</h3>
                        <span className="report-panel-sub">{summary!.functionEventsTotal.toLocaleString()} logged in last {days}d</span>
                    </div>
                    <ul className="report-bars">
                        {(() => {
                            const max = Math.max(...data.recentEventCounts.map((e) => e.total), 1);
                            return data.recentEventCounts.map((ev) => (
                                <li key={ev.eventType} className="report-bar-row">
                                    <span className="report-bar-label">{EVENT_LABELS[ev.eventType] ?? ev.eventType}</span>
                                    <span className="report-bar-track">
                                        <span
                                            className="report-bar-fill"
                                            style={{ width: `${Math.max(4, (ev.total / max) * 100)}%`, background: ev.failed > 0 ? '#FA9E52' : '#5C5C5C' }}
                                        />
                                    </span>
                                    <span className="report-bar-value">{ev.total.toLocaleString()}</span>
                                    <span className="report-bar-delta" style={{ color: ev.failed > 0 ? '#A8403E' : '#737373', fontSize: 11 }}>
                                        {ev.failed > 0 ? `${ev.failed} err` : ''}
                                    </span>
                                </li>
                            ));
                        })()}
                    </ul>
                </div>
            )}
        </div>
    );
};

type PickerSortKey = 'name' | 'orders' | 'packagesScanned' | 'issuesCaught' | 'medianPickSeconds';

const PickerTable: React.FC<{ rows: ManifestPickerStat[] }> = ({ rows }) => {
    const [sortKey, setSortKey] = useState<PickerSortKey>('orders');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

    const sorted = useMemo(() => {
        const list = rows.slice();
        list.sort((a, b) => {
            const av = a[sortKey];
            const bv = b[sortKey];
            const cmp =
                typeof av === 'string'
                    ? av.localeCompare(bv as string)
                    : (Number(av ?? -1)) - (Number(bv ?? -1));
            return sortDir === 'asc' ? cmp : -cmp;
        });
        return list;
    }, [rows, sortKey, sortDir]);

    const onSort = (key: string) => {
        if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setSortKey(key as PickerSortKey);
            setSortDir(key === 'name' ? 'asc' : 'desc');
        }
    };

    const columns: Column<ManifestPickerStat>[] = [
        {
            key: 'name',
            label: 'Picker',
            sortable: true,
            render: (r) => (
                <div>
                    <div style={{ fontWeight: 600 }}>{r.name}</div>
                    {r.email && <div style={{ fontSize: 11, color: '#737373' }}>{r.email}</div>}
                </div>
            ),
        },
        {
            key: 'orders',
            label: 'Orders',
            sortable: true,
            width: 110,
            align: 'right',
            render: (r) => (
                <span className="tabular-nums">
                    {r.orders} <span style={{ color: '#737373', fontSize: 11 }}>({r.completedOrders} done)</span>
                </span>
            ),
        },
        {
            key: 'packagesScanned',
            label: 'Cases',
            sortable: true,
            width: 90,
            align: 'right',
            render: (r) => <span className="tabular-nums">{r.packagesScanned.toLocaleString()}</span>,
        },
        {
            key: 'issuesCaught',
            label: 'Issues caught',
            sortable: true,
            width: 120,
            align: 'right',
            render: (r) => (
                <span className="tabular-nums" style={{ color: r.issuesCaught > 0 ? '#A8403E' : undefined, fontWeight: r.issuesCaught > 0 ? 600 : undefined }}>
                    {r.issuesCaught}
                </span>
            ),
        },
        {
            key: 'medianPickSeconds',
            label: 'Median time',
            sortable: true,
            width: 110,
            align: 'right',
            render: (r) => <span className="tabular-nums">{formatDuration(r.medianPickSeconds)}</span>,
        },
        {
            key: 'lastActiveAt',
            label: 'Last active',
            width: 140,
            align: 'right',
            render: (r) => <span style={{ fontSize: 12, color: '#737373' }}>{new Date(r.lastActiveAt).toLocaleDateString()}</span>,
        },
    ];

    return (
        <div className="report-panel report-panel--flush">
            <div className="report-panel-head report-panel-head--padded">
                <h3 className="report-panel-title">By picker</h3>
                <span className="report-panel-sub">adoption and throughput per team member</span>
            </div>
            <DataTable columns={columns} data={sorted} sortKey={sortKey} sortDir={sortDir} onSort={onSort} emptyMessage="No pickers recorded." />
        </div>
    );
};

type SessionSortKey = 'loadedAt' | 'orderNumber' | 'packagesScanned' | 'wholesaleValue' | 'issuesCaughtTotal' | 'pickSeconds';

const RecentSessionsTable: React.FC<{ rows: ManifestSessionRow[] }> = ({ rows }) => {
    const [sortKey, setSortKey] = useState<SessionSortKey>('loadedAt');
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

    const sorted = useMemo(() => {
        const list = rows.slice();
        list.sort((a, b) => {
            const av = a[sortKey];
            const bv = b[sortKey];
            const cmp =
                typeof av === 'string' || typeof bv === 'string'
                    ? String(av ?? '').localeCompare(String(bv ?? ''))
                    : Number(av ?? -1) - Number(bv ?? -1);
            return sortDir === 'asc' ? cmp : -cmp;
        });
        return list;
    }, [rows, sortKey, sortDir]);

    const onSort = (key: string) => {
        if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
        else {
            setSortKey(key as SessionSortKey);
            setSortDir(key === 'orderNumber' ? 'asc' : 'desc');
        }
    };

    const columns: Column<ManifestSessionRow>[] = [
        {
            key: 'orderNumber',
            label: 'Order',
            sortable: true,
            render: (r) => (
                <div>
                    <div style={{ fontWeight: 600 }}>
                        {r.orderNumber || 'Untitled order'}
                        {r.isSample && <span style={{ marginLeft: 6, fontSize: 10, color: '#737373' }}>(sample)</span>}
                    </div>
                    <div style={{ fontSize: 11, color: '#737373' }}>
                        {[r.buyer, r.buyerLicense, r.pickerName].filter(Boolean).join(' · ')}
                    </div>
                </div>
            ),
        },
        {
            key: 'status',
            label: 'Status',
            width: 110,
            render: (r) => {
                const st = STATUS_LABELS[r.status] ?? { label: r.status, color: '#737373' };
                return (
                    <div>
                        <span style={{ fontWeight: 600, fontSize: 12, color: st.color }}>{st.label}</span>
                        {r.manifestNumbers.length > 0 && (
                            <div style={{ fontSize: 11, fontFamily: 'monospace', color: '#5C5C5C' }}>
                                #{r.manifestNumbers[0]}
                            </div>
                        )}
                    </div>
                );
            },
        },
        {
            key: 'packagesScanned',
            label: 'Cases',
            sortable: true,
            width: 95,
            align: 'right',
            render: (r) => (
                <span className="tabular-nums">
                    {r.packagesScanned}
                    <span style={{ color: '#737373' }}>/{r.packagesExpected}</span>
                </span>
            ),
        },
        {
            key: 'wholesaleValue',
            label: 'Value',
            sortable: true,
            width: 105,
            align: 'right',
            render: (r) => <span className="tabular-nums">{r.wholesaleValue != null ? formatMoney(r.wholesaleValue) : '—'}</span>,
        },
        {
            key: 'issuesCaughtTotal',
            label: 'Caught',
            sortable: true,
            width: 105,
            align: 'right',
            render: (r) =>
                r.issuesCaughtTotal > 0 ? (
                    <span className="tabular-nums" style={{ color: r.issuesResolved ? '#1A7A42' : '#A8403E', fontWeight: 600 }}>
                        {r.issuesCaughtTotal}
                        {r.issuesResolved ? ' fixed' : ''}
                    </span>
                ) : (
                    <span style={{ color: '#737373' }}>0</span>
                ),
        },
        {
            key: 'pickSeconds',
            label: 'Time',
            sortable: true,
            width: 85,
            align: 'right',
            render: (r) => <span className="tabular-nums">{formatDuration(r.pickSeconds)}</span>,
        },
        {
            key: 'loadedAt',
            label: 'Loaded',
            sortable: true,
            width: 115,
            align: 'right',
            render: (r) => <span style={{ fontSize: 12, color: '#737373' }}>{new Date(r.loadedAt).toLocaleDateString()}</span>,
        },
    ];

    return (
        <div className="report-panel report-panel--flush">
            <div className="report-panel-head report-panel-head--padded">
                <h3 className="report-panel-title">Recent orders</h3>
                <span className="report-panel-sub">most recent {rows.length} pick sessions</span>
            </div>
            <DataTable columns={columns} data={sorted} sortKey={sortKey} sortDir={sortDir} onSort={onSort} emptyMessage="No orders recorded." />
        </div>
    );
};
