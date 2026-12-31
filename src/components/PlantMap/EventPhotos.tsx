import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Trash2, X } from 'lucide-react';
import { apiService } from '../../services/apiService';

/**
 * Photo thumbnails and a full-screen lightbox. Built for plant health events
 * and reused for extraction run photos: anything with signed `url` /
 * `thumbUrl` fields renders. Thumbnails come from the signed thumbUrl the
 * payload carries; the lightbox loads the full image. Deleting defaults to
 * the plant health endpoint; pass `deletePhoto` for other photo kinds.
 */

/** The fields a photo needs to show up here (PlantHealthPhoto and RunPhoto both satisfy it). */
export interface PhotoLike {
    id: string;
    url: string;
    thumbUrl: string;
    caption: string | null;
    takenAt: string;
}

const fmtTaken = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

interface PhotoStripProps<P extends PhotoLike> {
    photos: P[] | undefined;
    /** Thumbnail edge in px. Default 56. */
    size?: number;
    /** Show at most this many; the rest collapse into a "+N" tile. Default 4. */
    max?: number;
    /** Allow deleting from the lightbox; called with the removed photo after a successful delete. */
    onDeleted?: (photo: P) => void;
    /** How to delete one photo. Defaults to the plant health photo endpoint. */
    deletePhoto?: (photo: P) => Promise<void>;
    className?: string;
}

export const PhotoStrip = <P extends PhotoLike>({ photos, size = 56, max = 4, onDeleted, deletePhoto, className }: PhotoStripProps<P>) => {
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
                    onDeleted={onDeleted ? (p) => { setOpenIndex(null); onDeleted(p); } : undefined}
                    deletePhoto={deletePhoto}
                />
            )}
        </>
    );
};

interface PhotoLightboxProps<P extends PhotoLike> {
    photos: P[];
    index: number;
    onIndex: (i: number) => void;
    onClose: () => void;
    onDeleted?: (photo: P) => void;
    deletePhoto?: (photo: P) => Promise<void>;
}

const deletePlantHealthPhoto = (photo: PhotoLike) => apiService.deletePlantHealthPhoto(photo.id);

export const PhotoLightbox = <P extends PhotoLike>({ photos, index, onIndex, onClose, onDeleted, deletePhoto = deletePlantHealthPhoto }: PhotoLightboxProps<P>) => {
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
            await deletePhoto(photo);
            onDeleted(photo);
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
