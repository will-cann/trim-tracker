import React, { useEffect, useRef } from 'react';
import { Camera, ImagePlus, X, AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { preparePhoto, type PreparedPhoto } from '../../lib/imagePrep';

/**
 * Photo capture for the health event form. Files are shrunk in the browser
 * as soon as they're picked (see lib/imagePrep.ts), so the form holds
 * upload-ready base64 and a local preview per photo.
 */

export type PendingPhotoStatus = 'preparing' | 'ready' | 'uploading' | 'uploaded' | 'error';

export interface PendingPhoto {
    key: string;
    name: string;
    status: PendingPhotoStatus;
    prepared: PreparedPhoto | null;
    error?: string;
}

export const MAX_PICKED_PHOTOS = 6;

let nextKey = 0;

interface PhotoPickerProps {
    photos: PendingPhoto[];
    onChange: (update: (prev: PendingPhoto[]) => PendingPhoto[]) => void;
    disabled?: boolean;
}

export const PhotoPicker: React.FC<PhotoPickerProps> = ({ photos, onChange, disabled }) => {
    const cameraRef = useRef<HTMLInputElement>(null);
    const libraryRef = useRef<HTMLInputElement>(null);
    const previews = useRef<Set<string>>(new Set());

    useEffect(() => {
        const urls = previews.current;
        return () => { for (const u of urls) URL.revokeObjectURL(u); };
    }, []);

    const addFiles = (list: FileList | null) => {
        if (!list || list.length === 0) return;
        const files = Array.from(list).filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
        const room = Math.max(0, MAX_PICKED_PHOTOS - photos.length);
        for (const file of files.slice(0, room)) {
            const key = `p${++nextKey}`;
            onChange(prev => [...prev, { key, name: file.name, status: 'preparing', prepared: null }]);
            preparePhoto(file)
                .then(prepared => {
                    previews.current.add(prepared.previewUrl);
                    onChange(prev => prev.map(p => (p.key === key ? { ...p, status: 'ready', prepared } : p)));
                })
                .catch(err => {
                    onChange(prev => prev.map(p => (p.key === key ? { ...p, status: 'error', error: err instanceof Error ? err.message : 'Could not read this image' } : p)));
                });
        }
    };

    const remove = (key: string) => onChange(prev => prev.filter(p => p.key !== key));
    const full = photos.length >= MAX_PICKED_PHOTOS;

    return (
        <div>
            <div className="flex items-center justify-between mb-1">
                <label className="field-label mb-0">Photos</label>
                <span className="text-[11px] text-gray-400">{photos.length ? `${photos.length} of ${MAX_PICKED_PHOTOS}` : 'optional'}</span>
            </div>
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <input ref={libraryRef} type="file" accept="image/*" multiple className="hidden" onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <div className="room-map-photo-actions">
                <button type="button" className="room-map-photo-add" onClick={() => cameraRef.current?.click()} disabled={disabled || full}>
                    <Camera size={16} /> Take photo
                </button>
                <button type="button" className="room-map-photo-add" onClick={() => libraryRef.current?.click()} disabled={disabled || full}>
                    <ImagePlus size={16} /> Add from library
                </button>
            </div>
            {photos.length > 0 && (
                <ul className="room-map-photo-pending">
                    {photos.map(p => (
                        <li key={p.key} className={`room-map-photo-pending-item ${p.status}`}>
                            {p.prepared ? (
                                <img src={p.prepared.previewUrl} alt="" />
                            ) : (
                                <span className="room-map-photo-placeholder">{p.status === 'error' ? <AlertCircle size={16} /> : <Loader2 size={16} className="animate-spin" />}</span>
                            )}
                            <span className="room-map-photo-status" title={p.error ?? p.name}>
                                {p.status === 'uploading' && <Loader2 size={12} className="animate-spin" />}
                                {p.status === 'uploaded' && <CheckCircle2 size={12} />}
                                {p.status === 'error' && <AlertCircle size={12} />}
                            </span>
                            {p.status !== 'uploaded' && p.status !== 'uploading' && !disabled && (
                                <button type="button" className="room-map-photo-remove" onClick={() => remove(p.key)} aria-label={`Remove ${p.name}`}>
                                    <X size={12} />
                                </button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {photos.some(p => p.status === 'error') && (
                <p className="text-[11px] text-red-600 mt-1">{photos.find(p => p.status === 'error')?.error}</p>
            )}
        </div>
    );
};
