import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Check, ChevronDown, Eye, Pencil, Send, Sparkles, X } from 'lucide-react';
import { apiService } from '../../services/apiService';
import { BottomSheet } from '../PlantMap/BottomSheet';
import {
    SOP_DEPARTMENT_COLORS, SOP_DEPARTMENT_LABELS, SOP_GENERAL_COLOR, emptySopContent, publishProblems,
    type SectionKind, type SopBlockType, type SopContent, type SopDepartment, type StepBlock,
} from '../../../shared/sop/schema';
import { sopToPlainText } from '../../../shared/sop/text';
import type { ImportSopResponse, SopDetail } from '../../../shared/sop/types';
import { useSopDocument, findBlock } from './useSopDocument';
import { SopCanvas, SopDndProvider } from './SopCanvas';
import { BlockPalette } from './BlockPalette';
import { DetailsDrawer } from './DetailsDrawer';
import { SopReader } from './SopReader';

export interface ImportReview {
    confidence: number;
    notes: string[];
    unmapped: string[];
    source: 'import' | 'describe' | 'tidy';
}

interface Props {
    /** Existing SOP, or null for a new one. */
    initial: SopDetail | null;
    /** For a new SOP: starting title / department / content (e.g. from import). */
    seed?: { title?: string; department?: SopDepartment | null; content?: SopContent; source?: 'blank' | 'import' | 'describe' };
    importReview?: ImportReview | null;
    /** Departments this person may file under (`null` = company-wide). */
    departmentChoices: Array<SopDepartment | null>;
    canEdit: boolean;
    onBack: () => void;
    /** Called after every successful save so the list stays fresh. */
    onSaved?: (sop: SopDetail) => void;
}

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

const MOBILE_QUERY = '(max-width: 899px)';
function useIsNarrow(): boolean {
    const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(MOBILE_QUERY).matches);
    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return;
        const mq = window.matchMedia(MOBILE_QUERY);
        const fn = (e: MediaQueryListEvent) => setNarrow(e.matches);
        mq.addEventListener('change', fn);
        return () => mq.removeEventListener('change', fn);
    }, []);
    return narrow;
}

/**
 * Palette → canvas → details. Saves itself (debounced) once there is
 * something to save; a brand-new SOP is only created on the first edit so
 * an abandoned "New SOP" click leaves nothing behind.
 */
export const SopBuilder: React.FC<Props> = ({ initial, seed, importReview, departmentChoices, canEdit, onBack, onSaved }) => {
    const narrow = useIsNarrow();
    const [sop, setSop] = useState<SopDetail | null>(initial);
    const [title, setTitle] = useState(initial?.title ?? seed?.title ?? '');
    const [department, setDepartment] = useState<SopDepartment | null>(initial?.department ?? seed?.department ?? (departmentChoices.includes(null) ? null : departmentChoices[0] ?? null));
    const doc = useSopDocument(initial?.content ?? seed?.content ?? emptySopContent());
    const { content } = doc;
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [focusId, setFocusId] = useState<string | null>(null);
    const [preview, setPreview] = useState(!canEdit);
    const [saveState, setSaveState] = useState<SaveState>('idle');
    const [saveError, setSaveError] = useState<string | null>(null);
    const [publishing, setPublishing] = useState(false);
    const [publishOpen, setPublishOpen] = useState(false);
    const [review, setReview] = useState<ImportReview | null>(importReview ?? null);
    const [reviewOpen, setReviewOpen] = useState(true);
    const [tidying, setTidying] = useState(false);
    const [justPublished, setJustPublished] = useState(false);
    const [deptOpen, setDeptOpen] = useState(false);
    const deptRef = useRef<HTMLDivElement>(null);
    const publishRef = useRef<HTMLDivElement>(null);

    const readOnly = !canEdit || preview;
    const color = department ? SOP_DEPARTMENT_COLORS[department] : SOP_GENERAL_COLOR;
    const problems = useMemo(() => publishProblems(title, content), [title, content]);
    const selected = useMemo(() => (selectedId ? findBlock(content, selectedId) : null), [content, selectedId]);
    const selectedStep = selected?.block.type === 'step' ? (selected.block as StepBlock) : null;
    const presentKinds = useMemo(() => new Set<SectionKind>(content.sections.map(s => s.kind)), [content.sections]);

    // ── Autosave ────────────────────────────────────────────────────────────
    const lastSaved = useRef<{ title: string; department: SopDepartment | null; content: SopContent }>({
        title: initial?.title ?? '', department: initial?.department ?? null, content: initial?.content ?? content,
    });
    const seededNew = useRef(!initial && !!seed?.content);
    const inFlight = useRef(false);
    const queued = useRef(false);
    const sopRef = useRef(sop);
    sopRef.current = sop;

    const save = useCallback(async () => {
        if (!canEdit) return;
        if (inFlight.current) { queued.current = true; return; }
        const snapshot = { title, department, content };
        const changed = snapshot.title !== lastSaved.current.title || snapshot.department !== lastSaved.current.department || snapshot.content !== lastSaved.current.content;
        if (!changed && !seededNew.current) return;
        inFlight.current = true;
        setSaveState('saving');
        try {
            const saved = sopRef.current
                ? await apiService.updateSop({ id: sopRef.current.id, title: snapshot.title || 'Untitled SOP', department: snapshot.department, content: snapshot.content })
                : await apiService.createSop({ title: snapshot.title || 'Untitled SOP', department: snapshot.department, content: snapshot.content, source: seed?.source ?? 'blank' });
            seededNew.current = false;
            lastSaved.current = snapshot;
            setSop(saved);
            setSaveState('saved');
            setSaveError(null);
            onSaved?.(saved);
        } catch (e) {
            setSaveState('error');
            setSaveError(e instanceof Error ? e.message : 'Could not save.');
        } finally {
            inFlight.current = false;
            if (queued.current) { queued.current = false; void save(); }
        }
    }, [canEdit, title, department, content, seed?.source, onSaved]);

    const saveRef = useRef(save);
    saveRef.current = save;

    useEffect(() => {
        if (!canEdit) return;
        const changed = title !== lastSaved.current.title || department !== lastSaved.current.department || content !== lastSaved.current.content;
        if (!changed && !seededNew.current) return;
        setSaveState(s => (s === 'saving' ? s : 'dirty'));
        const t = setTimeout(() => { void saveRef.current(); }, seededNew.current ? 200 : 1000);
        return () => clearTimeout(t);
    }, [title, department, content, canEdit]);

    // Flush on leave.
    const handleBack = () => { void saveRef.current(); onBack(); };

    // ── Close popovers on outside click ─────────────────────────────────────
    useEffect(() => {
        if (!deptOpen && !publishOpen) return;
        const close = (e: MouseEvent) => {
            if (deptOpen && deptRef.current && !deptRef.current.contains(e.target as Node)) setDeptOpen(false);
            if (publishOpen && publishRef.current && !publishRef.current.contains(e.target as Node)) setPublishOpen(false);
        };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [deptOpen, publishOpen]);

    // ── Adding blocks ───────────────────────────────────────────────────────
    const addBlockAt = useCallback((sectionId: string, type: SopBlockType, index?: number) => {
        const id = doc.addBlock(sectionId, type, index);
        setSelectedId(id);
        setFocusId(id);
    }, [doc]);

    /** Palette tap: into the section of the selected block, else Procedure for steps, else the last section. */
    const addBlockSmart = useCallback((type: SopBlockType) => {
        let target = selected?.section.id;
        if (!target && type === 'step') target = content.sections.find(s => s.kind === 'procedure')?.id;
        if (!target) target = content.sections[content.sections.length - 1]?.id;
        if (!target) target = doc.addSection('procedure');
        addBlockAt(target, type);
    }, [selected, content.sections, doc, addBlockAt]);

    const addSection = useCallback((kind: SectionKind) => {
        const id = doc.addSection(kind);
        requestAnimationFrame(() => document.querySelector(`.sopb-section:last-of-type .sopb-section-title`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        return id;
    }, [doc]);

    // ── Publish ─────────────────────────────────────────────────────────────
    const publish = async () => {
        if (problems.length) { setPublishOpen(true); return; }
        setPublishing(true);
        try {
            await saveRef.current();
            const id = sopRef.current?.id;
            if (!id) throw new Error('Save the SOP first.');
            const published = await apiService.publishSop({ id });
            lastSaved.current = { title: published.title, department: published.department, content };
            setSop(published);
            onSaved?.(published);
            setJustPublished(true);
            setTimeout(() => setJustPublished(false), 2400);
        } catch (e) {
            setSaveError(e instanceof Error ? e.message : 'Could not publish.');
            setSaveState('error');
        } finally {
            setPublishing(false);
            setPublishOpen(false);
        }
    };

    // ── Tidy with AI ────────────────────────────────────────────────────────
    const tidy = async () => {
        if (tidying) return;
        setTidying(true);
        try {
            const result: ImportSopResponse = await apiService.importSop({ mode: 'tidy', text: sopToPlainText(title, content), department });
            doc.replace(result.content);
            if (!title.trim() && result.title) setTitle(result.title);
            setReview({ confidence: result.confidence, notes: result.notes, unmapped: result.unmapped, source: 'tidy' });
            setReviewOpen(true);
            setSelectedId(null);
        } catch (e) {
            setSaveError(e instanceof Error ? e.message : 'Could not tidy this SOP.');
            setSaveState('error');
        } finally {
            setTidying(false);
        }
    };

    // ── Status pill ─────────────────────────────────────────────────────────
    const statusLabel = !sop ? 'Not saved yet' : sop.status === 'published' ? (sop.hasDraftChanges || saveState === 'dirty' || saveState === 'saving' ? `v${sop.currentVersionNo} · unpublished changes` : `Published v${sop.currentVersionNo}`) : sop.status === 'archived' ? 'Archived' : 'Draft';
    const saveLabel = saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : saveState === 'dirty' ? 'Unsaved' : saveState === 'error' ? 'Not saved' : '';

    const drawer = selectedStep && !readOnly ? (
        <DetailsDrawer
            step={selectedStep}
            department={department}
            onChange={patch => doc.updateBlock(selectedStep.id, patch)}
            onRemove={() => { doc.removeBlock(selectedStep.id); setSelectedId(null); }}
            onClose={narrow ? () => setSelectedId(null) : undefined}
        />
    ) : null;

    return (
        <div className={`sopb ${narrow ? 'sopb--narrow' : ''}`} style={{ ['--sopb-accent' as string]: color }}>
            {/* ── Top bar ──────────────────────────────────────────────── */}
            <header className="sopb-top">
                <button className="btn-ghost sopb-back" onClick={handleBack} aria-label="Back to SOPs"><ArrowLeft size={18} /></button>
                <div className="sopb-top-main">
                    {readOnly ? (
                        <h1 className="sopb-title sopb-title--static">{title || 'Untitled SOP'}</h1>
                    ) : (
                        <input className="sopb-title" value={title} placeholder="Name this SOP" onChange={e => setTitle(e.target.value)} autoFocus={!initial && !seed?.title} />
                    )}
                    <div className="sopb-meta">
                        <div className="sopb-dept" ref={deptRef}>
                            <button type="button" className="sopb-pill sopb-pill--dept" style={{ ['--pill' as string]: color }} onClick={() => !readOnly && setDeptOpen(v => !v)} disabled={readOnly} aria-haspopup="listbox" aria-expanded={deptOpen}>
                                <span className="sopb-pill-dot" />
                                {department ? SOP_DEPARTMENT_LABELS[department] : 'Company-wide'}
                                {!readOnly && <ChevronDown size={12} />}
                            </button>
                            {deptOpen && (
                                <div className="sopb-menu" role="listbox">
                                    {departmentChoices.map(d => (
                                        <button key={d ?? 'all'} type="button" role="option" aria-selected={d === department} className={`sopb-menu-item ${d === department ? 'sopb-menu-item--active' : ''}`} onClick={() => { setDepartment(d); setDeptOpen(false); }}>
                                            <span className="sopb-pill-dot" style={{ background: d ? SOP_DEPARTMENT_COLORS[d] : SOP_GENERAL_COLOR }} />
                                            {d ? SOP_DEPARTMENT_LABELS[d] : 'Company-wide'}
                                            {d === department && <Check size={12} />}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                        <span className={`sopb-pill sopb-pill--status sopb-pill--${sop?.status ?? 'new'} ${justPublished ? 'sopb-pill--pop' : ''}`}>{justPublished ? 'Published' : statusLabel}</span>
                        {saveLabel && canEdit && <span className={`sopb-save sopb-save--${saveState}`}>{saveLabel}</span>}
                    </div>
                </div>
                <div className="sopb-top-actions">
                    {canEdit && (
                        <button className="btn-cancel" onClick={() => { setPreview(v => !v); setSelectedId(null); }} title={preview ? 'Back to editing' : 'See it as a technician would'}>
                            {preview ? <><Pencil size={14} /> Edit</> : <><Eye size={14} /> Preview</>}
                        </button>
                    )}
                    {canEdit && (
                        <div className="sopb-publish" ref={publishRef}>
                            <button className="btn-primary" onClick={publish} disabled={publishing || sop?.status === 'archived'} aria-describedby={problems.length ? 'sopb-publish-problems' : undefined}>
                                <Send size={14} /> {publishing ? 'Publishing…' : sop?.status === 'published' ? 'Publish changes' : 'Publish'}
                            </button>
                            {publishOpen && problems.length > 0 && (
                                <div className="sopb-menu sopb-menu--right sopb-problems" id="sopb-publish-problems" role="dialog">
                                    <div className="sopb-problems-title"><AlertCircle size={14} /> Almost there</div>
                                    <ul>{problems.map(p => <li key={p}>{p}</li>)}</ul>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </header>

            {saveError && (
                <div className="sopb-error" role="alert">
                    <AlertCircle size={14} /> {saveError}
                    <button type="button" className="sopb-card-remove" onClick={() => setSaveError(null)} aria-label="Dismiss"><X size={13} /></button>
                </div>
            )}

            {review && (
                <div className={`sopb-review sopb-review--${review.source}`}>
                    <div className="sopb-review-head">
                        <Sparkles size={15} />
                        <strong>{review.source === 'tidy' ? 'Tidied up' : review.source === 'describe' ? 'AI draft' : 'Imported'} — review before publishing.</strong>
                        <span className="sopb-review-conf">{Math.round(review.confidence * 100)}% confident</span>
                        {(review.notes.length > 0 || review.unmapped.length > 0) && (
                            <button type="button" className="sopb-review-toggle" onClick={() => setReviewOpen(v => !v)}>{reviewOpen ? 'Hide notes' : `${review.notes.length + review.unmapped.length} notes`}</button>
                        )}
                        <button type="button" className="sopb-card-remove" onClick={() => setReview(null)} aria-label="Dismiss"><X size={13} /></button>
                    </div>
                    {reviewOpen && (review.notes.length > 0 || review.unmapped.length > 0) && (
                        <div className="sopb-review-body">
                            {review.notes.length > 0 && <ul>{review.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
                            {review.unmapped.length > 0 && (
                                <details>
                                    <summary>Could not place ({review.unmapped.length})</summary>
                                    <ul>{review.unmapped.map((n, i) => <li key={i}>“{n}”</li>)}</ul>
                                </details>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* ── Body ─────────────────────────────────────────────────── */}
            {readOnly ? (
                <div className="sopb-body sopb-body--reader">
                    <SopReader title={title} department={department} content={content} versionNo={sop?.currentVersionNo} publishedAt={sop?.publishedAt} />
                </div>
            ) : (
                <SopDndProvider content={content} api={doc} onAddBlock={addBlockAt}>
                    <div className={`sopb-body ${selectedStep && !narrow ? 'sopb-body--with-drawer' : ''}`}>
                        <BlockPalette onAddBlock={addBlockSmart} onAddSection={addSection} presentKinds={presentKinds} onAskAi={tidying ? undefined : tidy} compact={narrow} />
                        <div className="sopb-page">
                            {tidying && <div className="sopb-tidying"><Sparkles size={14} /> Tidying up… keep the page open.</div>}
                            <input className="sopb-summary" value={content.summary ?? ''} placeholder="One-line summary (optional)" onChange={e => doc.setSummary(e.target.value)} />
                            <SopCanvas content={content} api={doc} department={department} selectedId={selectedId} onSelect={setSelectedId} focusId={focusId} onAddBlock={addBlockAt} />
                        </div>
                        {!narrow && drawer && <div className="sopb-side">{drawer}</div>}
                    </div>
                </SopDndProvider>
            )}

            {narrow && drawer && (
                <BottomSheet isOpen title={selectedStep?.title || 'Step'} onClose={() => setSelectedId(null)}>
                    {drawer}
                </BottomSheet>
            )}
        </div>
    );
};
