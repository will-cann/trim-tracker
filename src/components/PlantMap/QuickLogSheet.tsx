import React, { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, List, ScanBarcode, Search } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { PhotoPicker, type PendingPhoto } from './PhotoPicker';
import { PhotoSuggestionBanner } from './PhotoSuggestionBanner';
import { MetrcTagFinder, type ScannedPlantMatch } from './MetrcTagFinder';
import { apiService } from '../../services/apiService';
import type { MapPlant, RoomTable, PlantHealthSuggestion } from '../../types/plantMap';
import { CONTAMINANT_MAP, SEVERITY_LABELS, ROT_SCORE_SCALE, rotScoreToSeverity, contaminantAbbrev, shortTag, formatFoundLocation, formatPlantCell } from '../../types/plantMap';
import { SEVERITY_COLOR } from './plantMapColors';

export type QuickLogTarget =
    | { kind: 'plant'; plant: MapPlant; roomName?: string | null; isOtherRoom?: boolean; foundByScan?: boolean }
    | { kind: 'table'; table: RoomTable };

interface QuickLogSheetProps {
    isOpen: boolean;
    roomId: string;
    roomName: string;
    plants: MapPlant[];
    tables: RoomTable[];
    /** If already tapped on the grid/list (or scanned before picking a room), skips straight to Step 2 (Photo). */
    initialTarget?: QuickLogTarget | null;
    defaultContaminant?: string;
    /** When the sheet was opened from a room/scan chooser (LogPlantIssueFlow), offers a way back to it. */
    onBack?: () => void;
    onClose: () => void;
    onLogged: (info?: { roomName?: string | null }) => void;
}

type Step = 1 | 2 | 3;
type PickMode = 'scan' | 'browse';

const COMMON_CONTAMINANTS: ReadonlyArray<{ key: string; shortLabel: string }> = [
    { key: 'botrytis', shortLabel: 'Bud rot' },
    { key: 'powdery_mildew', shortLabel: 'Powdery mildew' },
    { key: 'spider_mites', shortLabel: 'Spider mites' },
    { key: 'thrips', shortLabel: 'Thrips' },
    { key: 'aphids', shortLabel: 'Aphids' },
    { key: 'nutrient_deficiency', shortLabel: 'Deficiency' },
    { key: 'other', shortLabel: 'Other' },
];

const targetLabel = (t: QuickLogTarget): string => {
    if (t.kind === 'plant') {
        const cell = formatPlantCell(t.plant);
        const where = t.isOtherRoom && t.roomName ? `${t.roomName} · ${cell}` : cell;
        return `${t.plant.label} (${t.plant.strainName} · ${where})`;
    }
    const strains = t.table.strains.map(s => s.strain).join('/');
    return `${strains} table · R${t.table.row + 1}·${t.table.col + 1}`;
};

const targetStrain = (t: QuickLogTarget): string | null =>
    t.kind === 'plant' ? t.plant.strainName : (t.table.strains[0]?.strain ?? null);

/**
 * 3-screen mobile quick-log flow:
 *   1. Find cell — defaults to "Scan Metrc tag" (with 1-tap "Browse cells" toggle)
 *      for plant rooms, or falls back directly to the table picker for table rooms.
 *      Skipped when a cell or scanned plant is already selected.
 *   2. Camera / photo capture + optional "Suggest from photo" prefill
 *   3. Issue + severity / rot score + Save (with upload retry safety)
 */
export const QuickLogSheet: React.FC<QuickLogSheetProps> = ({
    isOpen,
    roomId,
    roomName,
    plants,
    tables,
    initialTarget = null,
    defaultContaminant = 'botrytis',
    onBack,
    onClose,
    onLogged,
}) => {
    const isTableRoom = tables.length > 0 && plants.length === 0;
    const [target, setTarget] = useState<QuickLogTarget | null>(initialTarget);
    const [step, setStep] = useState<Step>(initialTarget ? 2 : 1);
    const [pickMode, setPickMode] = useState<PickMode>('scan');
    const [query, setQuery] = useState('');

    const [photos, setPhotos] = useState<PendingPhoto[]>([]);
    const [contaminant, setContaminant] = useState(defaultContaminant);
    const [severity, setSeverity] = useState(3);
    const [rotScore, setRotScore] = useState<number>(0.5);
    const [note, setNote] = useState('');

    const [suggesting, setSuggesting] = useState(false);
    const [suggestion, setSuggestion] = useState<PlantHealthSuggestion | null>(null);
    const [suggestError, setSuggestError] = useState<string | null>(null);
    const [preSuggestionSnapshot, setPreSuggestionSnapshot] = useState<{
        contaminant: string;
        severity: number;
        rotScore: number;
        note: string;
    } | null>(null);

    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [createdEventIds, setCreatedEventIds] = useState<string[] | null>(null);

    const budRot = contaminant === 'botrytis';
    const locked = createdEventIds != null;
    const preparing = photos.some(p => p.status === 'preparing');
    const readyPhoto = photos.find(p => p.status === 'ready' && p.prepared != null)?.prepared ?? null;
    const pendingUploads = photos.filter(p => (p.status === 'ready' || p.status === 'error') && p.prepared);
    const resolvedRoomName = target?.kind === 'plant' ? (target.roomName ?? roomName) : roomName;
    // When opened directly from a facility-wide scan (no room list loaded into this sheet),
    // Step 2's Back button returns to the parent scan/room chooser.
    const backFromStep2ToParent = Boolean(initialTarget && plants.length === 0 && tables.length === 0 && onBack);

    const filteredPlants = useMemo(() => {
        const q = query.trim().toLowerCase();
        return plants.filter(p => {
            if (!q) return true;
            const coord = p.row != null && p.col != null ? `r${p.row + 1}·${p.col + 1} r${p.row + 1} ${p.col + 1}` : 'not placed off';
            return p.label.toLowerCase().includes(q)
                || p.strainName.toLowerCase().includes(q)
                || (p.tag?.toLowerCase().includes(q) ?? false)
                || coord.includes(q);
        });
    }, [plants, query]);

    const filteredTables = useMemo(() => {
        const q = query.trim().toLowerCase();
        return tables.filter(t => {
            if (!q) return true;
            const strains = t.strains.map(s => s.strain).join(' ').toLowerCase();
            const coord = `r${t.row + 1}·${t.col + 1} r${t.row + 1} ${t.col + 1}`;
            return strains.includes(q) || coord.includes(q) || (t.section?.toLowerCase().includes(q) ?? false);
        });
    }, [tables, query]);

    const groups = useMemo(() => Object.entries(CONTAMINANT_MAP).reduce<Record<string, Array<[string, string]>>>((acc, [key, info]) => {
        (acc[info.category] ??= []).push([key, info.label]);
        return acc;
    }, {}), []);

    const handleScannedPlant = (match: ScannedPlantMatch) => {
        setTarget({
            kind: 'plant',
            plant: match.plant,
            roomName: match.roomName ?? roomName,
            isOtherRoom: match.isOtherRoom,
            foundByScan: true,
        });
        setStep(2);
    };

    const handleSuggest = async (advanceToIssue = false) => {
        if (!readyPhoto || suggesting || locked) return;
        setSuggesting(true);
        setSuggestError(null);
        try {
            const res = await apiService.suggestPlantHealthFromPhoto({
                mediaType: readyPhoto.mediaType,
                data: readyPhoto.data,
                strainName: target ? (targetStrain(target) ?? undefined) : undefined,
                growthPhase: target?.kind === 'plant' ? target.plant.growthPhase : 'flowering',
                isTableRoom: target?.kind === 'table' || isTableRoom,
            });
            setSuggestion(res);
            if (res.contaminant) {
                setPreSuggestionSnapshot(prev => prev ?? { contaminant, severity, rotScore, note });
                setContaminant(res.contaminant);
                if (res.contaminant === 'botrytis' && res.rotScore != null) {
                    setRotScore(res.rotScore);
                    setSeverity(rotScoreToSeverity(res.rotScore));
                } else if (res.severity != null) {
                    setSeverity(res.severity);
                }
                if (res.suggestedNote && !note.trim()) {
                    setNote(res.suggestedNote);
                }
            }
            if (advanceToIssue) setStep(3);
        } catch (e) {
            setSuggestError(e instanceof Error ? e.message : 'Could not analyze photo');
        } finally {
            setSuggesting(false);
        }
    };

    const resetSuggestion = () => {
        if (preSuggestionSnapshot) {
            setContaminant(preSuggestionSnapshot.contaminant);
            setSeverity(preSuggestionSnapshot.severity);
            setRotScore(preSuggestionSnapshot.rotScore);
            setNote(preSuggestionSnapshot.note);
            setPreSuggestionSnapshot(null);
        }
        setSuggestion(null);
        setSuggestError(null);
    };

    const uploadPhotos = async (eventIds: string[]): Promise<number> => {
        let failed = 0;
        for (const photo of photos) {
            if (!photo.prepared || photo.status === 'uploaded' || photo.status === 'uploading') continue;
            setPhotos(prev => prev.map(p => (p.key === photo.key ? { ...p, status: 'uploading', error: undefined } : p)));
            try {
                await apiService.uploadPlantHealthPhoto({
                    eventIds,
                    mediaType: photo.prepared.mediaType,
                    data: photo.prepared.data,
                    thumb: photo.prepared.thumb,
                    width: photo.prepared.width,
                    height: photo.prepared.height,
                    takenAt: photo.prepared.takenAt,
                });
                setPhotos(prev => prev.map(p => (p.key === photo.key ? { ...p, status: 'uploaded' } : p)));
            } catch (e) {
                failed += 1;
                const msg = e instanceof Error ? e.message : 'Upload failed';
                setPhotos(prev => prev.map(p => (p.key === photo.key ? { ...p, status: 'error', error: msg } : p)));
            }
        }
        return failed;
    };

    const submit = async () => {
        if (!target) return;
        setSubmitting(true);
        setError(null);
        let eventIds = createdEventIds;
        try {
            if (!eventIds) {
                const payload = target.kind === 'table'
                    ? {
                        roomId,
                        row: target.table.row,
                        col: target.table.col,
                        strainName: target.table.strains[0]?.strain ?? undefined,
                    }
                    : { plantIds: [target.plant.id] };

                const result = await apiService.logPlantHealthEvent({
                    ...payload,
                    contaminant,
                    severity: budRot ? rotScoreToSeverity(rotScore) : severity,
                    rotScore: budRot ? rotScore : undefined,
                    note: note.trim() || undefined,
                });
                eventIds = result.created.map(e => e.id);
                setCreatedEventIds(eventIds);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Failed to log issue');
            setSubmitting(false);
            return;
        }
        const failed = await uploadPhotos(eventIds);
        if (failed > 0) {
            setError(`Issue saved, but ${failed} photo${failed === 1 ? '' : 's'} failed to upload. Tap Retry upload, or close to keep the entry.`);
            setSubmitting(false);
            return;
        }
        onLogged({ roomName: resolvedRoomName });
    };

    const close = () => (createdEventIds ? onLogged({ roomName: resolvedRoomName }) : onClose());

    const stepTitles: Record<Step, string> = {
        1: isTableRoom ? '1 · Pick table' : pickMode === 'scan' ? '1 · Scan Metrc tag' : '1 · Pick cell',
        2: '2 · Take photo',
        3: isTableRoom ? '3 · Score & save' : '3 · Issue & save',
    };

    const matchBannerText = useMemo(() => {
        if (target?.kind !== 'plant') return null;
        if (target.foundByScan || target.isOtherRoom) {
            return formatFoundLocation(target.plant, target.roomName ?? roomName, Boolean(target.isOtherRoom || target.foundByScan));
        }
        if (target.plant.row == null || target.plant.col == null) {
            return 'Not placed on grid';
        }
        return null;
    }, [target, roomName]);

    const footer = step === 2 ? (
        <div className="pm-quicklog-footer">
            {!locked && (
                <button
                    type="button"
                    className="btn-cancel pm-tap-btn"
                    onClick={() => (backFromStep2ToParent ? onBack?.() : setStep(1))}
                    disabled={suggesting}
                >
                    <ArrowLeft size={16} /> {backFromStep2ToParent ? 'Scan' : 'Cell'}
                </button>
            )}
            <button
                type="button"
                className="btn-primary pm-tap-btn flex-1 justify-center"
                onClick={() => setStep(3)}
                disabled={preparing || suggesting}
            >
                {preparing ? 'Preparing photo…' : photos.length > 0 ? 'Next: pick issue' : 'Skip photo'} <ArrowRight size={16} />
            </button>
        </div>
    ) : step === 3 ? (
        <div className="pm-quicklog-footer">
            <button
                type="button"
                className="btn-cancel pm-tap-btn"
                onClick={() => (locked ? close() : setStep(2))}
                disabled={submitting}
            >
                {locked ? 'Close' : <><ArrowLeft size={16} /> Photo</>}
            </button>
            <button
                type="button"
                className="btn-primary pm-tap-btn flex-1 justify-center"
                onClick={submit}
                disabled={submitting || preparing || !target || (locked && pendingUploads.length === 0)}
            >
                <Check size={16} />
                {submitting
                    ? (locked ? 'Uploading photos…' : 'Saving…')
                    : locked
                        ? `Retry upload (${pendingUploads.length})`
                        : target?.kind === 'table' ? 'Save table score' : 'Save issue'}
            </button>
        </div>
    ) : onBack ? (
        <div className="pm-quicklog-footer">
            <button type="button" className="btn-cancel pm-tap-btn" onClick={onBack}>
                <ArrowLeft size={16} /> Room
            </button>
        </div>
    ) : undefined;

    return (
        <BottomSheet
            isOpen={isOpen}
            title={stepTitles[step]}
            subtitle={target && step > 1 ? targetLabel(target) : roomName}
            onClose={close}
            disableBackdropClose={submitting}
            footer={footer}
        >
            {/* 3-step indicator */}
            <ol className="pm-steps" aria-label="Quick log steps">
                {([
                    [1, isTableRoom ? 'Table' : 'Cell'],
                    [2, 'Photo'],
                    [3, 'Issue'],
                ] as const).map(([num, label]) => (
                    <li key={num} className={`pm-step${step === num ? ' active' : step > num ? ' done' : ''}`}>
                        <span className="pm-step-num">{num}</span>
                        <span>{label}</span>
                    </li>
                ))}
            </ol>

            {/* ── Step 1: Find cell (Scan Metrc tag default for plant rooms; table picker for table rooms) ── */}
            {step === 1 && (
                <div className="pm-quicklog-step" data-testid="quicklog-step-1">
                    {!isTableRoom && (
                        <div className="pm-mode-toggle" role="tablist" aria-label="Find plant cell">
                            <button
                                type="button"
                                role="tab"
                                aria-selected={pickMode === 'scan'}
                                className={`pm-mode-toggle-btn${pickMode === 'scan' ? ' active' : ''}`}
                                onClick={() => setPickMode('scan')}
                            >
                                <ScanBarcode size={15} /> Scan Metrc tag
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={pickMode === 'browse'}
                                className={`pm-mode-toggle-btn${pickMode === 'browse' ? ' active' : ''}`}
                                onClick={() => setPickMode('browse')}
                            >
                                <List size={15} /> Browse cells
                            </button>
                        </div>
                    )}

                    {!isTableRoom && pickMode === 'scan' ? (
                        <MetrcTagFinder
                            currentRoomId={roomId}
                            currentRoomName={roomName}
                            currentRoomPlants={plants}
                            onFound={handleScannedPlant}
                            onBrowse={() => setPickMode('browse')}
                            browseLabel="Browse cells"
                        />
                    ) : (
                        <>
                            <div className="pm-search-wrap">
                                <Search size={16} className="pm-search-icon" />
                                <input
                                    type="search"
                                    value={query}
                                    onChange={e => setQuery(e.target.value)}
                                    placeholder={isTableRoom ? 'Filter by strain or bench (e.g. R2)…' : 'Filter by plant, tag, strain, or cell…'}
                                    className="field-input pm-search-input"
                                />
                            </div>
                            <div className="pm-quicklog-list">
                                {isTableRoom ? (
                                    filteredTables.length === 0 ? (
                                        <p className="text-xs text-gray-500 text-center py-6">No matching tables.</p>
                                    ) : filteredTables.map(t => (
                                        <button
                                            key={t.id}
                                            type="button"
                                            className="pm-bench-row"
                                            onClick={() => { setTarget({ kind: 'table', table: t }); setStep(2); }}
                                        >
                                            <span className="pm-bench-coord">R{t.row + 1}·{t.col + 1}</span>
                                            <span className="pm-bench-main">
                                                <span className="pm-bench-title">{t.strains.map(s => s.strain).join('/')}</span>
                                                <span className="pm-bench-sub">{t.plantCount} plants{t.section ? ` · ${t.section}` : ''}</span>
                                            </span>
                                            <ArrowRight size={16} className="pm-bench-chev" />
                                        </button>
                                    ))
                                ) : (
                                    filteredPlants.length === 0 ? (
                                        <p className="text-xs text-gray-500 text-center py-6">No matching plants in this room.</p>
                                    ) : filteredPlants.map(p => (
                                        <button
                                            key={p.id}
                                            type="button"
                                            className="pm-bench-row"
                                            onClick={() => { setTarget({ kind: 'plant', plant: p, roomName }); setStep(2); }}
                                        >
                                            <span className="pm-bench-coord">
                                                {p.row != null && p.col != null ? `R${p.row + 1}·${p.col + 1}` : 'Off'}
                                            </span>
                                            <span className="pm-bench-main">
                                                <span className="pm-bench-title">{p.label}</span>
                                                <span className="pm-bench-sub">
                                                    <span>{p.strainName}</span>
                                                    {p.row == null && <span>· Not placed on grid</span>}
                                                    {p.tag && <span className="font-mono">· {shortTag(p.tag)}</span>}
                                                </span>
                                            </span>
                                            {p.activeIssues.length > 0 && (
                                                <span className="pm-bench-badge" style={{ background: '#C44442' }}>
                                                    {contaminantAbbrev(p.activeIssues[0].contaminant)}
                                                </span>
                                            )}
                                            <ArrowRight size={16} className="pm-bench-chev" />
                                        </button>
                                    ))
                                )}
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* ── Step 2: Camera / photo capture ── */}
            {step === 2 && (
                <div className="pm-quicklog-step space-y-4" data-testid="quicklog-step-2">
                    {matchBannerText && (
                        <div className="pm-tag-notice pm-tag-notice--success" role="status" data-testid="quicklog-match-banner">
                            <CheckCircle2 size={16} className="shrink-0" />
                            <span>{matchBannerText}</span>
                        </div>
                    )}
                    <p className="text-xs text-gray-500">
                        Snap a close-up of the affected leaf or cola, or skip straight to picking the issue.
                    </p>
                    <PhotoPicker photos={photos} onChange={setPhotos} disabled={submitting} />
                    <PhotoSuggestionBanner
                        canSuggest={!!readyPhoto && !locked}
                        suggesting={suggesting}
                        suggestion={suggestion}
                        error={suggestError}
                        onSuggest={() => handleSuggest(true)}
                        onReset={preSuggestionSnapshot ? resetSuggestion : undefined}
                        disabled={submitting || locked}
                    />
                </div>
            )}

            {/* ── Step 3: Issue + severity + save ── */}
            {step === 3 && (
                <div className="pm-quicklog-step space-y-4" data-testid="quicklog-step-3">
                    <PhotoSuggestionBanner
                        canSuggest={!!readyPhoto && !locked}
                        suggesting={suggesting}
                        suggestion={suggestion}
                        error={suggestError}
                        onSuggest={() => handleSuggest(false)}
                        onReset={preSuggestionSnapshot ? resetSuggestion : undefined}
                        disabled={submitting || locked}
                    />

                    <div>
                        <label className="field-label">Issue</label>
                        <div className="pm-issue-chips">
                            {COMMON_CONTAMINANTS.map(c => (
                                <button
                                    key={c.key}
                                    type="button"
                                    className={`pm-issue-chip${contaminant === c.key ? ' active' : ''}`}
                                    onClick={() => setContaminant(c.key)}
                                    disabled={locked}
                                >
                                    {c.shortLabel}
                                </button>
                            ))}
                        </div>
                        <select
                            aria-label="All issues"
                            value={contaminant}
                            onChange={e => setContaminant(e.target.value)}
                            className="field-input w-full mt-2 pm-tap-select"
                            disabled={locked}
                        >
                            {(['fungus', 'pest', 'virus', 'general'] as const).map(cat => (
                                <optgroup key={cat} label={{ fungus: 'Fungi', pest: 'Pests', virus: 'Viruses', general: 'General' }[cat]}>
                                    {(groups[cat] ?? []).map(([key, label]) => (
                                        <option key={key} value={key}>{label}</option>
                                    ))}
                                </optgroup>
                            ))}
                        </select>
                    </div>

                    {budRot ? (
                        <div>
                            <label className="field-label">Bud rot score</label>
                            <div className="room-map-score-grid">
                                {ROT_SCORE_SCALE.map(l => (
                                    <button
                                        key={l.score}
                                        type="button"
                                        className={`room-map-score-btn pm-score-btn${rotScore === l.score ? ' active' : ''}`}
                                        style={rotScore === l.score ? { borderColor: SEVERITY_COLOR[l.severity], background: `${SEVERITY_COLOR[l.severity]}1A` } : undefined}
                                        onClick={() => setRotScore(l.score)}
                                        disabled={locked}
                                    >
                                        <span className="room-map-score-num" style={{ background: SEVERITY_COLOR[l.severity] }}>{l.score}</span>
                                        <span className="room-map-score-label">{l.label}</span>
                                        <span className="room-map-score-meaning">{l.meaning}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <div>
                            <label className="field-label">Severity · {SEVERITY_LABELS[severity]}</label>
                            <div className="pm-sev-row">
                                {[1, 2, 3, 4, 5].map(n => (
                                    <button
                                        key={n}
                                        type="button"
                                        className={`pm-sev-btn${severity === n ? ' active' : ''}`}
                                        style={severity === n ? { background: SEVERITY_COLOR[n], borderColor: SEVERITY_COLOR[n] } : undefined}
                                        onClick={() => setSeverity(n)}
                                        disabled={locked}
                                        title={SEVERITY_LABELS[n]}
                                    >
                                        {n}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div>
                        <label className="field-label">Notes (optional)</label>
                        <textarea
                            value={note}
                            onChange={e => setNote(e.target.value)}
                            rows={2}
                            placeholder="e.g. Grey mold inside top cola, bench edge"
                            className="field-input w-full"
                            disabled={locked}
                        />
                    </div>

                    {error && <p className="text-xs text-red-600">{error}</p>}
                </div>
            )}
        </BottomSheet>
    );
};
