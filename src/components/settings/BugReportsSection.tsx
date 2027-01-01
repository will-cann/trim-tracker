import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiService } from '../../services/apiService';
import { CenteredSpinner } from '../Spinner';
import { BUG_STATUSES, type BugReportSummary, type BugStatus } from '../../../shared/bugReports';

/**
 * Settings → Bug reports (admin only): the company's reports, newest first,
 * with a status toggle (open → triaged → closed). The notification email's
 * "Open in NeuroCann" link lands here with `?report=<id>` highlighted.
 */

type Filter = 'all' | BugStatus;

const STATUS_LABEL: Record<BugStatus, string> = { open: 'Open', triaged: 'Triaged', closed: 'Closed' };

/** `?report=<id>` from the email link; consumed so a reload shows the plain list. */
function consumeRequestedReport(): string | null {
    try {
        const url = new URL(window.location.href);
        const id = url.searchParams.get('report');
        if (!id) return null;
        url.searchParams.delete('report');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        return id;
    } catch {
        return null;
    }
}

const when = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
};

export const BugReportsSection: React.FC = () => {
    const [reports, setReports] = useState<BugReportSummary[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [filter, setFilter] = useState<Filter>('all');
    const [highlight] = useState<string | null>(() => consumeRequestedReport());
    const [busy, setBusy] = useState<string | null>(null);

    const load = useCallback(async () => {
        setError(null);
        try {
            setReports(await apiService.getBugReports());
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load bug reports');
            setReports(prev => prev ?? []);
        }
    }, []);

    useEffect(() => { void load(); }, [load]);

    useEffect(() => {
        if (!highlight || !reports) return;
        document.getElementById(`bug-${highlight}`)?.scrollIntoView({ block: 'center' });
    }, [highlight, reports]);

    const setStatus = async (report: BugReportSummary, status: BugStatus) => {
        if (status === report.status) return;
        setBusy(report.id);
        setError(null);
        try {
            const next = await apiService.updateBugReportStatus(report.id, status);
            setReports(prev => (prev ?? []).map(r => (r.id === next.id ? next : r)));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to update the report');
        } finally {
            setBusy(null);
        }
    };

    const visible = (reports ?? []).filter(r => filter === 'all' || r.status === filter);
    const counts = BUG_STATUSES.reduce<Record<BugStatus, number>>((acc, s) => {
        acc[s] = (reports ?? []).filter(r => r.status === s).length;
        return acc;
    }, { open: 0, triaged: 0, closed: 0 });

    return (
        <div>
            <div className="settings-section-header">
                <div>
                    <h3 className="settings-section-title">Bug reports</h3>
                    <p className="settings-section-desc">What your team has reported from “Report a bug”. Every report also goes to the NeuroCann team by email.</p>
                </div>
                <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={() => void load()} disabled={reports === null} aria-label="Refresh">
                    <RefreshCw size={14} /> Refresh
                </button>
            </div>

            {error && <div className="sync-message sync-message--error" role="alert">{error}</div>}

            {reports === null ? (
                <CenteredSpinner label="Loading reports…" height="py-12" />
            ) : (
                <>
                    <div className="bug-filter" role="tablist" aria-label="Filter by status">
                        <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All ({reports.length})</button>
                        {BUG_STATUSES.map(s => (
                            <button key={s} type="button" className={filter === s ? 'active' : ''} onClick={() => setFilter(s)}>{STATUS_LABEL[s]} ({counts[s]})</button>
                        ))}
                    </div>

                    {visible.length === 0 ? (
                        <p className="text-sm text-gray-500 py-6">
                            {reports.length === 0 ? 'No reports yet. The “Report” button at the bottom of the sidebar files one.' : 'Nothing with that status.'}
                        </p>
                    ) : (
                        <ul className="bug-list" aria-label="Bug reports">
                            {visible.map(r => (
                                <li key={r.id} id={`bug-${r.id}`} className={`bug-card ${highlight === r.id ? 'highlight' : ''}`}>
                                    <div className="bug-card-head">
                                        <span className="bug-card-ref">{r.reference}</span>
                                        <span className={`bug-pill bug-pill--${r.severity}`}>{r.severity}</span>
                                        <span className={`bug-pill bug-pill--${r.status}`}>{STATUS_LABEL[r.status]}</span>
                                        {r.source === 'ai' && <span className="bug-pill bug-pill--closed">via AI chat</span>}
                                        <span className="bug-card-meta" title={r.createdAt}>{when(r.createdAt)}</span>
                                    </div>
                                    <div className="bug-card-body">{r.description}</div>
                                    {r.expected && <div className="bug-card-expected"><strong>Expected:</strong> {r.expected}</div>}
                                    {r.screenshotUrl && (
                                        <a href={r.screenshotUrl} target="_blank" rel="noreferrer" title={r.screenshotOrigin === 'auto' ? 'Captured from the page when the form opened' : 'Uploaded by the reporter'}>
                                            <img src={r.screenshotUrl} alt={`Screenshot for ${r.reference} (${r.screenshotOrigin === 'auto' ? 'captured from the page' : 'uploaded'})`} className="bug-card-shot" loading="lazy" />
                                        </a>
                                    )}
                                    <div className="bug-card-foot">
                                        <label className="text-xs text-gray-500" htmlFor={`bug-status-${r.id}`}>Status</label>
                                        <select
                                            id={`bug-status-${r.id}`}
                                            className="bug-status-select"
                                            value={r.status}
                                            disabled={busy === r.id}
                                            onChange={e => void setStatus(r, e.target.value as BugStatus)}
                                        >
                                            {BUG_STATUSES.map(s => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                                        </select>
                                        <span className="text-xs text-gray-500">
                                            {r.reporter.email ?? 'unknown reporter'}{r.reporter.role ? ` · ${r.reporter.role}` : ''}
                                            {r.currentView ? ` · on ${r.currentView}` : ''}
                                            {r.appVersion ? ` · build ${r.appVersion}` : ''}
                                        </span>
                                    </div>
                                    <details className="bug-details">
                                        <summary>Technical details ({r.recentErrors.length} recent error{r.recentErrors.length === 1 ? '' : 's'})</summary>
                                        <pre>{[
                                            `URL: ${r.pageUrl ?? '-'}`,
                                            `Viewport: ${r.viewport ?? '-'}`,
                                            `Browser: ${r.userAgent ?? '-'}`,
                                            `Email: ${r.notifyStatus ?? '-'}`,
                                            '',
                                            ...(r.recentErrors.length
                                                ? r.recentErrors.map(e => `${e.at}  ${e.kind}${e.status !== undefined ? ` ${e.status}` : ''}  ${e.message}${e.url ? `  (${e.url})` : ''}`)
                                                : ['(no recent errors captured)']),
                                            ...(r.appState ? ['', 'App state:', JSON.stringify(r.appState, null, 2)] : []),
                                        ].join('\n')}</pre>
                                    </details>
                                </li>
                            ))}
                        </ul>
                    )}
                </>
            )}
        </div>
    );
};
