import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, BookOpen, Clock, FileUp, ListChecks, Plus, Sparkles } from 'lucide-react';
import type { ProcessTemplate } from '../../types/definitions';
import { apiService } from '../../services/apiService';
import { useAuth } from '../../contexts/authContext';
import { CenteredSpinner } from '../Spinner';
import { DashboardHeader } from '../ui';
import { CultivationSOPBuilder } from '../Cultivation/CultivationSOPBuilder';
import { ProcessTemplateList } from '../Extraction/ProcessTemplateList';
import { PHASE_LABELS } from '../Cultivation/cultivationSOPAdapter';
import { normalizeRole } from '../../lib/navForRole';
import {
    SOP_DEPARTMENTS, SOP_DEPARTMENT_COLORS, SOP_DEPARTMENT_LABELS, SOP_GENERAL_COLOR,
    type SopDepartment,
} from '../../../shared/sop/schema';
import { canCreateSop, canEditSop, editableDepartments } from '../../../shared/sop/access';
import type { ImportSopResponse, SopDetail, SopSummary } from '../../../shared/sop/types';
import { SopBuilder, type ImportReview } from './SopBuilder';
import { ImportSopModal } from './ImportSopModal';
import './sop-builder.css';

type Tab = 'sops' | 'run-templates' | 'cultivation-timelines';

type Screen =
    | { kind: 'list' }
    | { kind: 'loading'; id: string }
    | { kind: 'builder'; sop: SopDetail | null; seed?: { title?: string; department?: SopDepartment | null; content?: SopDetail['content']; source?: 'blank' | 'import' | 'describe' }; review?: ImportReview | null };

const LAST_DEPT_KEY = 'neurocann:sop:lastDepartment';

function formatMinutes(min: number | null): string | null {
    if (!min) return null;
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
}

/**
 * SOPs home: the library of department SOPs (new builder), with the older
 * extraction "run templates" and cultivation timelines kept one tab away
 * because runs and the planner still read them.
 */
export function SOPsDashboard() {
    const { user } = useAuth();
    const role = normalizeRole(user?.role);
    const departments = useMemo(() => user?.departments ?? [], [user?.departments]);
    const mayCreate = canCreateSop(role, departments);
    const deptChoices = useMemo(() => editableDepartments(role, departments, SOP_DEPARTMENTS), [role, departments]);

    const [tab, setTab] = useState<Tab>('sops');
    const [screen, setScreen] = useState<Screen>({ kind: 'list' });
    const [sops, setSops] = useState<SopSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [unavailable, setUnavailable] = useState<string | null>(null);
    const [filter, setFilter] = useState<SopDepartment | 'all' | 'general'>('all');
    const [showArchived, setShowArchived] = useState(false);
    const [importMode, setImportMode] = useState<'import' | 'describe' | null>(null);

    // Legacy cultivation timelines (phase × track grid) stay reachable only while any exist.
    const [legacyCultivation, setLegacyCultivation] = useState<ProcessTemplate[]>([]);
    const [legacyEditing, setLegacyEditing] = useState<ProcessTemplate | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const list = await apiService.getSops(showArchived);
            setSops(list);
            setUnavailable(null);
        } catch (e) {
            const status = (e as { status?: number }).status;
            setUnavailable(status === 503 ? 'SOPs are being set up on this workspace. Check back shortly.' : (e instanceof Error ? e.message : 'Could not load SOPs.'));
        } finally {
            setLoading(false);
        }
    }, [showArchived]);

    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        apiService.getProcessTemplates('cultivation').then(setLegacyCultivation).catch(() => setLegacyCultivation([]));
    }, []);

    const defaultDepartment = useMemo<SopDepartment | null>(() => {
        const last = typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_DEPT_KEY) : null;
        if (last && deptChoices.includes(last as SopDepartment)) return last as SopDepartment;
        return deptChoices.find((d): d is SopDepartment => d !== null) ?? null;
    }, [deptChoices]);

    const openSop = async (id: string) => {
        setScreen({ kind: 'loading', id });
        try {
            const sop = await apiService.getSop(id);
            setScreen({ kind: 'builder', sop });
        } catch (e) {
            setUnavailable(e instanceof Error ? e.message : 'Could not open this SOP.');
            setScreen({ kind: 'list' });
        }
    };

    const startBlank = () => setScreen({ kind: 'builder', sop: null, seed: { department: defaultDepartment, source: 'blank' } });

    const onImported = (result: ImportSopResponse, department: SopDepartment | null) => {
        setImportMode(null);
        setScreen({
            kind: 'builder',
            sop: null,
            seed: { title: result.title, department, content: result.content, source: importMode ?? 'import' },
            review: { confidence: result.confidence, notes: result.notes, unmapped: result.unmapped, source: importMode ?? 'import' },
        });
    };

    const onSaved = (sop: SopDetail) => {
        if (sop.department) localStorage.setItem(LAST_DEPT_KEY, sop.department);
        setSops(prev => {
            const summary: SopSummary = { ...sop };
            const i = prev.findIndex(s => s.id === sop.id);
            if (i === -1) return [summary, ...prev];
            const next = prev.slice();
            next[i] = summary;
            return next;
        });
    };

    const archive = async (sop: SopSummary) => {
        if (!window.confirm(`Archive “${sop.title}”? It stays readable under “Show archived”.`)) return;
        try {
            await apiService.archiveSop(sop.id);
            setSops(prev => prev.filter(s => s.id !== sop.id || showArchived).map(s => (s.id === sop.id ? { ...s, status: 'archived' as const } : s)));
        } catch (e) {
            setUnavailable(e instanceof Error ? e.message : 'Could not archive.');
        }
    };

    // ── Builder screens ─────────────────────────────────────────────────────
    if (screen.kind === 'loading') return <div className="dashboard"><CenteredSpinner /></div>;
    if (screen.kind === 'builder') {
        const dept = screen.sop?.department ?? screen.seed?.department ?? null;
        const editable = screen.sop ? screen.sop.canEdit : canEditSop(role, departments, dept) || (mayCreate && deptChoices.length > 0);
        return (
            <SopBuilder
                key={screen.sop?.id ?? 'new'}
                initial={screen.sop}
                seed={screen.seed}
                importReview={screen.review}
                departmentChoices={deptChoices.length ? deptChoices : [dept]}
                canEdit={editable}
                onBack={() => { setScreen({ kind: 'list' }); void load(); }}
                onSaved={onSaved}
            />
        );
    }
    if (legacyEditing) {
        return (
            <CultivationSOPBuilder
                initialTemplate={legacyEditing}
                onBack={() => setLegacyEditing(null)}
                onSaved={() => { setLegacyEditing(null); apiService.getProcessTemplates('cultivation').then(setLegacyCultivation).catch(() => undefined); }}
            />
        );
    }

    // ── List ────────────────────────────────────────────────────────────────
    const counts = new Map<string, number>();
    for (const s of sops) counts.set(s.department ?? 'general', (counts.get(s.department ?? 'general') ?? 0) + 1);
    const visible = sops.filter(s => filter === 'all' || (filter === 'general' ? s.department === null : s.department === filter));
    const filterChips: Array<{ key: SopDepartment | 'all' | 'general'; label: string; color: string }> = [
        { key: 'all', label: 'All', color: '#6B7280' },
        ...SOP_DEPARTMENTS.filter(d => counts.has(d)).map(d => ({ key: d, label: SOP_DEPARTMENT_LABELS[d], color: SOP_DEPARTMENT_COLORS[d] })),
        ...(counts.has('general') ? [{ key: 'general' as const, label: 'Company-wide', color: SOP_GENERAL_COLOR }] : []),
    ];

    return (
        <div className="dashboard">
            <DashboardHeader
                eyebrow="Operations"
                title="SOPs"
                density="compact"
                actions={tab === 'sops' && mayCreate ? (
                    <div className="sopl-actions">
                        <button className="btn-cancel" onClick={() => setImportMode('import')} title="PDF, photo or pasted text"><FileUp size={15} /> Import</button>
                        <button className="btn-cancel" onClick={() => setImportMode('describe')} title="Describe it in a sentence; the AI drafts it"><Sparkles size={15} /> Describe</button>
                        <button className="btn-new-batch" onClick={startBlank}><Plus size={16} /> New SOP</button>
                    </div>
                ) : undefined}
            />

            <div className="extraction-tabs">
                <button className={`extraction-tab ${tab === 'sops' ? 'extraction-tab--active' : ''}`} onClick={() => setTab('sops')}>SOPs</button>
                <button className={`extraction-tab ${tab === 'run-templates' ? 'extraction-tab--active' : ''}`} onClick={() => setTab('run-templates')} title="Extraction templates that pre-fill runs and the planner">Run templates</button>
                {legacyCultivation.length > 0 && (
                    <button className={`extraction-tab ${tab === 'cultivation-timelines' ? 'extraction-tab--active' : ''}`} onClick={() => setTab('cultivation-timelines')}>Cultivation timelines</button>
                )}
            </div>

            {tab === 'run-templates' && <ProcessTemplateList />}

            {tab === 'cultivation-timelines' && (
                <div className="sops-list">
                    {legacyCultivation.map(t => (
                        <div key={t.id} className="sops-card" onClick={() => setLegacyEditing(t)}>
                            <div className="sops-card-main">
                                <div className="sops-card-title">{t.name}</div>
                                {t.description && <div className="sops-card-desc">{t.description}</div>}
                                <div className="sops-card-meta">
                                    {t.phaseDurations && (
                                        <span className="sops-card-phases">
                                            {Object.entries(t.phaseDurations).filter(([, w]) => w > 0).map(([p, w]) => `${PHASE_LABELS[p] ?? p} ${w}w`).join(' / ')}
                                        </span>
                                    )}
                                    <span className="sops-card-steps">{t.steps.length} events</span>
                                    {t.isPreset && <span className="sops-card-badge">Preset</span>}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {tab === 'sops' && (
                <>
                    {unavailable && <div className="sopl-notice">{unavailable}</div>}
                    {loading ? (
                        <CenteredSpinner />
                    ) : sops.length === 0 && !unavailable ? (
                        <div className="sopl-empty">
                            <div className="sopl-empty-art"><BookOpen size={28} /></div>
                            <h3>No SOPs yet</h3>
                            <p>Write how your facility does things, once, in a format every department shares. Technicians read; managers edit.</p>
                            {mayCreate ? (
                                <div className="sopl-empty-actions">
                                    <button className="sopl-start" onClick={startBlank}>
                                        <Plus size={18} /><span><strong>Start blank</strong><small>Drag steps onto the page</small></span>
                                    </button>
                                    <button className="sopl-start" onClick={() => setImportMode('import')}>
                                        <FileUp size={18} /><span><strong>Import a document</strong><small>PDF, photo or pasted text</small></span>
                                    </button>
                                    <button className="sopl-start" onClick={() => setImportMode('describe')}>
                                        <Sparkles size={18} /><span><strong>Describe it</strong><small>One sentence → a draft</small></span>
                                    </button>
                                </div>
                            ) : (
                                <p className="sopl-muted">A department manager or director can add the first one.</p>
                            )}
                        </div>
                    ) : (
                        <>
                            <div className="sopl-filters">
                                {filterChips.map(c => (
                                    <button key={c.key} type="button" className={`sopl-chip ${filter === c.key ? 'sopl-chip--active' : ''}`} style={{ ['--chip' as string]: c.color }} onClick={() => setFilter(c.key)}>
                                        <span className="sopb-pill-dot" />{c.label}
                                        <span className="sopl-chip-count">{c.key === 'all' ? sops.length : counts.get(c.key) ?? 0}</span>
                                    </button>
                                ))}
                                <label className="sopl-archived-toggle">
                                    <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} /> Show archived
                                </label>
                            </div>
                            <div className="sopl-grid">
                                {visible.map(s => {
                                    const color = s.department ? SOP_DEPARTMENT_COLORS[s.department] : SOP_GENERAL_COLOR;
                                    const mins = formatMinutes(s.estMinutes);
                                    return (
                                        <div key={s.id} className={`sopl-card ${s.status === 'archived' ? 'sopl-card--archived' : ''}`} style={{ ['--card' as string]: color }} onClick={() => void openSop(s.id)} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') void openSop(s.id); }}>
                                            <div className="sopl-card-top">
                                                <span className="sopl-card-dept">{s.department ? SOP_DEPARTMENT_LABELS[s.department] : 'Company-wide'}</span>
                                                <span className={`sopb-pill sopb-pill--status sopb-pill--${s.status}`}>
                                                    {s.status === 'published' ? (s.hasDraftChanges ? `v${s.currentVersionNo} · edits` : `v${s.currentVersionNo}`) : s.status === 'archived' ? 'Archived' : 'Draft'}
                                                </span>
                                            </div>
                                            <div className="sopl-card-title">{s.title}</div>
                                            {s.summary && <div className="sopl-card-summary">{s.summary}</div>}
                                            <div className="sopl-card-meta">
                                                <span><ListChecks size={12} /> {s.stepCount} {s.stepCount === 1 ? 'step' : 'steps'}</span>
                                                {mins && <span><Clock size={12} /> {mins}</span>}
                                                <span className="sopl-card-updated">{new Date(s.updatedAt).toLocaleDateString()}</span>
                                            </div>
                                            {s.canEdit && s.status !== 'archived' && (
                                                <button type="button" className="sopl-card-archive" onClick={e => { e.stopPropagation(); void archive(s); }} title="Archive" aria-label={`Archive ${s.title}`}><Archive size={14} /></button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </>
            )}

            {importMode && (
                <ImportSopModal
                    mode={importMode}
                    departments={deptChoices}
                    defaultDepartment={defaultDepartment}
                    onClose={() => setImportMode(null)}
                    onResult={onImported}
                />
            )}
        </div>
    );
}
