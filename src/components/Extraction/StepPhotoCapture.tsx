import React, { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { RunPhoto } from '../../types/definitions';
import { apiService } from '../../services/apiService';
import { preparePhoto } from '../../lib/imagePrep';
import { PhotoStrip } from '../PlantMap/EventPhotos';
import { MAX_PHOTOS_PER_STEP, MAX_RUN_LEVEL_PHOTOS, photosNeeded } from '../../../shared/extraction/runPhotos';

// ─────────────────────────────────────────────────────────────────────────────
// StepPhotoCapture — photos on one extraction run step (or on the run itself).
//
// Shows the requirement ("needs photo 0/1"), the photos already taken, and a
// camera + library picker. A picked file is shrunk in the browser (the same
// imagePrep helper the bug report and plant health photos use: ≤ 1600 px
// JPEG + thumbnail) and uploaded straight away, so the photo survives a
// reload and counts toward the Finalize gate without waiting for the modal.
// ─────────────────────────────────────────────────────────────────────────────

interface StepPhotoCaptureProps {
    runId: string;
    /** null = run-level photo. */
    stepId: string | null;
    photos: RunPhoto[] | undefined;
    requiresPhoto?: boolean | null;
    photoPrompt?: string | null;
    photoMinCount?: number | null;
    /** Whether the picker is offered (active or planned runs). */
    canEdit: boolean;
    /** Smaller thumbnails and no prompt line (Finish modal). */
    compact?: boolean;
    /** Called with the step's full photo list after an upload or a delete. */
    onPhotosChange?: (photos: RunPhoto[]) => void;
}

interface PendingUpload {
    key: string;
    status: 'preparing' | 'uploading' | 'error';
    previewUrl: string | null;
    error?: string;
}

let nextKey = 0;

export const StepPhotoCapture: React.FC<StepPhotoCaptureProps> = ({
    runId, stepId, photos: photosProp, requiresPhoto, photoPrompt, photoMinCount, canEdit, compact, onPhotosChange,
}) => {
    const [photos, setPhotos] = useState<RunPhoto[]>(photosProp ?? []);
    const [pending, setPending] = useState<PendingUpload[]>([]);
    const latest = useRef<RunPhoto[]>(photos);
    const cameraRef = useRef<HTMLInputElement>(null);
    const libraryRef = useRef<HTMLInputElement>(null);
    const previews = useRef<Set<string>>(new Set());

    // Resync when the parent refetches the run. Only a new array instance
    // triggers this, so an undefined prop never loops.
    useEffect(() => {
        if (!photosProp || photosProp === latest.current) return;
        setPhotos(photosProp);
        latest.current = photosProp;
    }, [photosProp]);

    useEffect(() => {
        const urls = previews.current;
        return () => { for (const u of urls) URL.revokeObjectURL(u); };
    }, []);

    const commit = (next: RunPhoto[]) => {
        latest.current = next;
        setPhotos(next);
        onPhotosChange?.(next);
    };

    const cap = stepId ? MAX_PHOTOS_PER_STEP : MAX_RUN_LEVEL_PHOTOS;
    const need = photosNeeded({ requiresPhoto, photoMinCount });
    const have = photos.length;
    const met = need === 0 || have >= need;
    const full = have + pending.length >= cap;

    const addFiles = (list: FileList | null) => {
        if (!list || list.length === 0) return;
        const files = Array.from(list).filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
        const room = Math.max(0, cap - have - pending.length);
        for (const file of files.slice(0, room)) {
            const key = `rp${++nextKey}`;
            setPending(prev => [...prev, { key, status: 'preparing', previewUrl: null }]);
            preparePhoto(file)
                .then(async prepared => {
                    previews.current.add(prepared.previewUrl);
                    setPending(prev => prev.map(p => (p.key === key ? { ...p, status: 'uploading', previewUrl: prepared.previewUrl } : p)));
                    const { photo } = await apiService.uploadExtractionRunPhoto({
                        runId,
                        runStepId: stepId,
                        mediaType: prepared.mediaType,
                        data: prepared.data,
                        thumb: prepared.thumb,
                        width: prepared.width,
                        height: prepared.height,
                        takenAt: prepared.takenAt,
                    });
                    setPending(prev => prev.filter(p => p.key !== key));
                    commit([...latest.current, photo]);
                })
                .catch(err => {
                    const message = err instanceof Error ? err.message : 'Could not upload this photo';
                    setPending(prev => prev.map(p => (p.key === key ? { ...p, status: 'error', error: message } : p)));
                });
        }
    };

    const dismissPending = (key: string) => setPending(prev => prev.filter(p => p.key !== key));

    const showRequirement = Boolean(requiresPhoto);
    if (!showRequirement && !canEdit && photos.length === 0) return null;

    const thumbSize = compact ? 44 : 56;
    const sizeClass = compact ? 'run-step-photos--compact' : '';

    return (
        <div className={`run-step-photos ${sizeClass}`} data-testid={stepId ? `step-photos-${stepId}` : 'run-photos'}>
            {(showRequirement || (photoPrompt && !compact)) && (
                <div className="run-step-photos-head">
                    {showRequirement && (
                        <span className={`run-step-checkin ${met ? 'run-step-checkin--filled' : 'run-step-checkin--missing'}`}>
                            {met ? <CheckCircle2 size={12} /> : <Camera size={12} />}
                            <span className={met ? 'run-step-photos-ok' : 'run-step-checkin-badge'}>
                                {met ? `photo${need > 1 ? 's' : ''} ✓` : `needs photo${need > 1 ? 's' : ''} ${have}/${need}`}
                            </span>
                        </span>
                    )}
                    {photoPrompt && !compact && <span className="run-step-photos-prompt">{photoPrompt}</span>}
                </div>
            )}

            {(photos.length > 0 || pending.length > 0) && (
                <div className="run-step-photos-row">
                    <PhotoStrip
                        photos={photos}
                        size={thumbSize}
                        max={cap}
                        deletePhoto={canEdit ? (p) => apiService.deleteExtractionRunPhoto(p.id) : undefined}
                        onDeleted={canEdit ? (p) => commit(latest.current.filter(x => x.id !== p.id)) : undefined}
                    />
                    {pending.map(p => (
                        <span
                            key={p.key}
                            className={`run-step-photos-pending run-step-photos-pending--${p.status}`}
                            style={{ width: thumbSize, height: thumbSize }}
                            title={p.error ?? (p.status === 'uploading' ? 'Uploading…' : 'Preparing…')}
                            onClick={p.status === 'error' ? () => dismissPending(p.key) : undefined}
                        >
                            {p.previewUrl && <img src={p.previewUrl} alt="" />}
                            <span className="run-step-photos-pending-icon">
                                {p.status === 'error' ? <AlertCircle size={14} /> : <Loader2 size={14} className="animate-spin" />}
                            </span>
                        </span>
                    ))}
                </div>
            )}

            {canEdit && (
                <>
                    <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} data-testid="step-photo-camera-input" />
                    <input ref={libraryRef} type="file" accept="image/*" multiple className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
                    <div className="room-map-photo-actions run-step-photos-actions">
                        <button type="button" className="room-map-photo-add run-step-photos-btn" onClick={() => cameraRef.current?.click()} disabled={full}>
                            <Camera size={14} /> {photos.length > 0 ? 'Take another' : 'Take photo'}
                        </button>
                        <button type="button" className="room-map-photo-add run-step-photos-btn" onClick={() => libraryRef.current?.click()} disabled={full}>
                            <ImagePlus size={14} /> From library
                        </button>
                    </div>
                </>
            )}
            {pending.some(p => p.status === 'error') && (
                <p className="run-step-photos-error">{pending.find(p => p.status === 'error')?.error} — tap the photo to dismiss.</p>
            )}
        </div>
    );
};
