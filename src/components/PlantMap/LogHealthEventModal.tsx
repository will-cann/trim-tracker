import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from '../ui';
import { apiService } from '../../services/apiService';
import type { PlantHealthSuggestion } from '../../types/plantMap';
import { CONTAMINANT_MAP, SEVERITY_LABELS, ROT_SCORE_SCALE, rotScoreToSeverity } from '../../types/plantMap';
import { SEVERITY_COLOR } from './plantMapColors';
import { PhotoPicker, type PendingPhoto } from './PhotoPicker';
import { PhotoSuggestionBanner } from './PhotoSuggestionBanner';

interface LogHealthEventModalProps {
    /** Individually tracked plants to log on. */
    plants: Array<{ id: string; label: string; strainName: string }>;
    /** Or one table cell in a table-granularity room. */
    cell?: { roomId: string; row: number; col: number; label: string; strainName: string | null } | null;
    defaultContaminant?: string;
    onClose: () => void;
    onLogged: () => void;
}

const today = () => new Date().toISOString().slice(0, 10);

export const LogHealthEventModal: React.FC<LogHealthEventModalProps> = ({ plants, cell = null, defaultContaminant = 'botrytis', onClose, onLogged }) => {
    const [contaminant, setContaminant] = useState(defaultContaminant);
    const [severity, setSeverity] = useState(3);
    const [rotScore, setRotScore] = useState<number>(0.5);
    const [note, setNote] = useState('');
    const [observedAt, setObservedAt] = useState(today());
    const [photos, setPhotos] = useState<PendingPhoto[]>([]);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [suggesting, setSuggesting] = useState(false);
    const [suggestion, setSuggestion] = useState<PlantHealthSuggestion | null>(null);
    const [suggestError, setSuggestError] = useState<string | null>(null);
    const [preSuggestionSnapshot, setPreSuggestionSnapshot] = useState<{
        contaminant: string;
        severity: number;
        rotScore: number;
        note: string;
    } | null>(null);
    // Set once the event rows exist, so a failed photo upload retries the upload, not the log.
    const [createdEventIds, setCreatedEventIds] = useState<string[] | null>(null);

    const budRot = contaminant === 'botrytis';
    const targetCount = cell ? 1 : plants.length;
    const preparing = photos.some(p => p.status === 'preparing');
    const readyPhoto = photos.find(p => p.status === 'ready' && p.prepared != null)?.prepared ?? null;
    const pendingUploads = photos.filter(p => p.status === 'ready' || p.status === 'error').filter(p => p.prepared);

    const suggestFromPhoto = async () => {
        if (!readyPhoto || suggesting || locked) return;
        setSuggesting(true);
        setSuggestError(null);
        try {
            const strainName = cell?.strainName ?? plants[0]?.strainName ?? undefined;
            const res = await apiService.suggestPlantHealthFromPhoto({
                mediaType: readyPhoto.mediaType,
                data: readyPhoto.data,
                strainName,
                isTableRoom: !!cell,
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
        setSubmitting(true);
        setError(null);
        let eventIds = createdEventIds;
        try {
            if (!eventIds) {
                const result = await apiService.logPlantHealthEvent({
                    ...(cell ? { roomId: cell.roomId, row: cell.row, col: cell.col, strainName: cell.strainName ?? undefined } : { plantIds: plants.map(p => p.id) }),
                    contaminant,
                    severity: budRot ? rotScoreToSeverity(rotScore) : severity,
                    rotScore: budRot ? rotScore : undefined,
                    note: note.trim() || undefined,
                    observedAt: observedAt ? `${observedAt}T12:00:00` : undefined,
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
            setError(`The issue is logged, but ${failed} photo${failed === 1 ? '' : 's'} didn't upload. Retry, or close to keep the entry without ${failed === 1 ? 'it' : 'them'}.`);
            setSubmitting(false);
            return;
        }
        onLogged();
    };

    const close = () => (createdEventIds ? onLogged() : onClose());
    // Once logged, only the photos can still change.
    const locked = createdEventIds != null;

    const groups = Object.entries(CONTAMINANT_MAP).reduce<Record<string, Array<[string, string]>>>((acc, [key, info]) => {
        (acc[info.category] ??= []).push([key, info.label]);
        return acc;
    }, {});
    const groupLabel: Record<string, string> = { fungus: 'Fungi', pest: 'Pests', virus: 'Viruses', general: 'General' };

    return (
        <Modal
            title={cell ? 'Score this table' : 'Log plant health issue'}
            titleIcon={<AlertTriangle size={16} className="text-amber-500" />}
            contentClassName="creation-modal"
            size="sm"
            onClose={close}
            footer={
                <>
                    <button onClick={close} className="btn-cancel" disabled={submitting}>{createdEventIds ? 'Close' : 'Cancel'}</button>
                    <button onClick={submit} className="btn-primary" disabled={submitting || preparing || targetCount === 0 || (createdEventIds != null && pendingUploads.length === 0)}>
                        {submitting
                            ? (createdEventIds ? 'Uploading photos…' : 'Saving…')
                            : createdEventIds
                                ? `Retry upload (${pendingUploads.length})`
                                : preparing
                                    ? 'Preparing photos…'
                                    : cell ? 'Log score' : `Log on ${plants.length} plant${plants.length === 1 ? '' : 's'}`}
                    </button>
                </>
            }
        >
            <div className="space-y-4">
                <div>
                    <p className="text-[11px] uppercase tracking-wider text-gray-400 mb-1">{cell ? 'Table' : 'Plants'}</p>
                    <div className="flex flex-wrap gap-1">
                        {cell ? (
                            <span className="px-2 py-0.5 text-[11px] font-medium bg-gray-100 text-gray-700 rounded-full">
                                {cell.label} <span className="text-gray-400">· R{cell.row + 1}·{cell.col + 1}</span>
                            </span>
                        ) : plants.map(p => (
                            <span key={p.id} className="px-2 py-0.5 text-[11px] font-medium bg-gray-100 text-gray-700 rounded-full">
                                {p.label} <span className="text-gray-400">· {p.strainName}</span>
                            </span>
                        ))}
                    </div>
                </div>

                <div>
                    <label className="field-label">Issue</label>
                    <select value={contaminant} onChange={e => setContaminant(e.target.value)} className="field-input w-full" disabled={locked}>
                        {['fungus', 'pest', 'virus', 'general'].map(cat => (
                            <optgroup key={cat} label={groupLabel[cat]}>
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
                                    className={`room-map-score-btn ${rotScore === l.score ? 'active' : ''}`}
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
                        <label className="field-label">Severity</label>
                        <div className="room-map-severity">
                            {[1, 2, 3, 4, 5].map(n => (
                                <button
                                    key={n}
                                    type="button"
                                    className={`room-map-severity-btn ${severity === n ? 'active' : ''}`}
                                    style={severity === n ? { background: SEVERITY_COLOR[n], borderColor: SEVERITY_COLOR[n] } : undefined}
                                    onClick={() => setSeverity(n)}
                                    disabled={locked}
                                    title={SEVERITY_LABELS[n]}
                                >
                                    {n}
                                </button>
                            ))}
                            <span className="text-xs text-gray-500 ml-2">{SEVERITY_LABELS[severity]}</span>
                        </div>
                    </div>
                )}

                <PhotoPicker photos={photos} onChange={setPhotos} disabled={submitting} />

                <PhotoSuggestionBanner
                    canSuggest={!!readyPhoto && !locked}
                    suggesting={suggesting}
                    suggestion={suggestion}
                    error={suggestError}
                    onSuggest={suggestFromPhoto}
                    onReset={preSuggestionSnapshot ? resetSuggestion : undefined}
                    disabled={submitting || locked}
                />

                <div>
                    <label className="field-label">Observed on</label>
                    <input type="date" value={observedAt} max={today()} onChange={e => setObservedAt(e.target.value)} className="field-input w-full" disabled={locked} />
                </div>

                <div>
                    <label className="field-label">Notes</label>
                    <textarea
                        value={note}
                        onChange={e => setNote(e.target.value)}
                        rows={2}
                        placeholder="e.g. Grey mold inside the top cola, bench edge near the dehumidifier"
                        className="field-input w-full"
                        disabled={locked}
                    />
                </div>

                {error && <p className="text-xs text-red-600">{error}</p>}
            </div>
        </Modal>
    );
};
