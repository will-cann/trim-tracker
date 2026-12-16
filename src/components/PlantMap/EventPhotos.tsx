import React, { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Trash2, X } from 'lucide-react';
import type { PlantHealthPhoto } from '../../types/plantMap';
import { apiService } from '../../services/apiService';

/**
 * Photos on a health event: a thumbnail strip for lists and panels, and a
 * full-screen lightbox. Thumbnails come from the signed thumbUrl the event
 * payload carries; the lightbox loads the full image.
 */

const fmtTaken = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

interface PhotoStripProps {
    photos: PlantHealthPhoto[] | undefined;
    /** Thumbnail edge in px. Default 56. */
    size?: number;
    /** Show at most this many; the rest collapse into a "+N" tile. Default 4. */
    max?: number;
    /** Allow deleting from the lightbox; called after a successful delete. */
    onDeleted?: () => void;
    className?: string;
}

export const PhotoStrip: React.FC<PhotoStripProps> = ({ photos, size = 56, max = 4, onDeleted, className }) => {
    const [openIndex, setOpenIndex] = useState<number | null>(null);
    if (!photos || photos.length === 0) return null;
    const shown = photos.slice(0, max);
    const extra = photos.length - shown.length;
    return (
        <>
            <div className={`room-map-photo-strip ${className ?? ''}`} style={{ ['--photo-size' as string]: `${size}px` }}>
                {shown.map((p, i) => (
                    <button
                        key={p.id}
                        type="button"
                        className="room-map-photo-thumb"
                        onClick={(e) => { e.stopPropagation(); setOpenIndex(i); }}
                        title={p.caption ?? `Photo · ${fmtTaken(p.takenAt)}`}
                        aria-label={p.caption ? `Open photo: ${p.caption}` : `Open photo taken ${fmtTaken(p.takenAt)}`}
                    >
                        <img src={p.thumbUrl} alt={p.caption ?? ''} loading="lazy" decoding="async" />
                        {i === shown.length - 1 && extra > 0 && <span className="room-map-photo-more">+{extra}</span>}
                    </button>
                ))}
            </div>
            {openIndex != null && (
                <PhotoLightbox
                    photos={photos}
                    index={openIndex}
                    onIndex={setOpenIndex}
                    onClose={() => setOpenIndex(null)}
                    onDeleted={onDeleted ? () => { setOpenIndex(null); onDeleted(); } : undefined}
                />
            )}
        </>
    );
};

interface PhotoLightboxProps {
    photos: PlantHealthPhoto[];
    index: number;
    onIndex: (i: number) => void;
    onClose: () => void;
    onDeleted?: () => void;
}

export const PhotoLightbox: React.FC<PhotoLightboxProps> = ({ photos, index, onIndex, onClose, onDeleted }) => {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const photo = photos[Math.min(index, photos.length - 1)];
    const prev = useCallback(() => onIndex((index - 1 + photos.length) % photos.length), [index, photos.length, onIndex]);
    const next = useCallback(() => onIndex((index + 1) % photos.length), [index, photos.length, onIndex]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowLeft' && photos.length > 1) prev();
            else if (e.key === 'ArrowRight' && photos.length > 1) next();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose, prev, next, photos.length]);

    if (!photo) return null;

    const remove = async () => {
        if (!onDeleted || !window.confirm('Remove this photo?')) return;
        setBusy(true);
        setError(null);
        try {
            await apiService.deletePlantHealthPhoto(photo.id);
            onDeleted();
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Failed to remove photo');
            setBusy(false);
        }
    };

    return (
        <div className="room-map-lightbox" role="dialog" aria-modal="true" aria-label="Photo" onClick={onClose}>
            <div className="room-map-lightbox-bar" onClick={e => e.stopPropagation()}>
                <span className="room-map-lightbox-meta">
                    {photo.caption ? <strong>{photo.caption}</strong> : null}
                    {photo.caption ? ' · ' : ''}{fmtTaken(photo.takenAt)}
                    {photos.length > 1 ? ` · ${index + 1} of ${photos.length}` : ''}
                </span>
                <span className="flex items-center gap-1">
                    {onDeleted && (
                        <button type="button" className="room-map-lightbox-btn" onClick={remove} disabled={busy} title="Remove photo" aria-label="Remove photo">
                            <Trash2 size={16} />
                        </button>
                    )}
                    <button type="button" className="room-map-lightbox-btn" onClick={onClose} title="Close" aria-label="Close">
                        <X size={18} />
                    </button>
                </span>
            </div>
            <div className="room-map-lightbox-stage" onClick={e => e.stopPropagation()}>
                {photos.length > 1 && (
                    <button type="button" className="room-map-lightbox-nav left" onClick={prev} aria-label="Previous photo"><ChevronLeft size={22} /></button>
                )}
                <img src={photo.url} alt={photo.caption ?? ''} />
                {photos.length > 1 && (
                    <button type="button" className="room-map-lightbox-nav right" onClick={next} aria-label="Next photo"><ChevronRight size={22} /></button>
                )}
            </div>
            {error && <p className="room-map-lightbox-error">{error}</p>}
        </div>
    );
};
