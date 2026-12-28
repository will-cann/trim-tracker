import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Camera, CameraOff, Loader2, RefreshCw, ScanBarcode } from 'lucide-react';
import { MetrcCameraScanner, type CameraScannerErrorKind } from '../MetrcCameraScanner';
import { apiService } from '../../services/apiService';
import { beep } from '../../lib/beep';
import { isEditableTarget, WEDGE_SUFFIX_KEYS } from '../../lib/wedge';
import type { MapPlant } from '../../types/plantMap';
import { isMetrcTag, matchPlantByTag, normalizeTag, parseTagQuery, shortTag, contaminantAbbrev } from '../../types/plantMap';

export interface ScannedPlantMatch {
    plant: MapPlant;
    roomId: string | null;
    roomName: string | null;
    /** True when the matched plant lives in a different room than `currentRoomId`. */
    isOtherRoom: boolean;
}

export interface MetrcTagFinderProps {
    /** Current room context (omitted when scanning facility-wide before choosing a room). */
    currentRoomId?: string | null;
    currentRoomName?: string | null;
    currentRoomPlants?: readonly MapPlant[];
    /** Called when a single plant is matched or chosen from an ambiguous list. */
    onFound: (match: ScannedPlantMatch) => void;
    /** 1-tap escape hatch to switch to browsing cells or rooms. */
    onBrowse?: () => void;
    /** Label for the browse fallback button. */
    browseLabel?: string;
    /** When false, disables global HID keyboard-wedge redirection. */
    active?: boolean;
}

type FinderStatus =
    | { kind: 'invalid'; message: string }
    | { kind: 'not-found'; query: string; displayTag: string }
    | { kind: 'error'; message: string }
    | { kind: 'ambiguous'; query: string; matches: ScannedPlantMatch[] };

/**
 * Default Metrc tag scanner & finder for Plant Map cell discovery:
 *  - Live rear-camera barcode scanner (Code 128 / Code 39 / QR / DataMatrix)
 *  - Always-ready uncontrolled input for USB / Bluetooth HID wedge scanners
 *    and manual full-tag or trailing-digit (4–7+ digits) entry
 *  - Resolves against the current room first, then falls back to company-wide
 *    cross-room lookup so scanning a plant in any room finds its cell cleanly.
 */
export const MetrcTagFinder: React.FC<MetrcTagFinderProps> = ({
    currentRoomId = null,
    currentRoomName = null,
    currentRoomPlants,
    onFound,
    onBrowse,
    browseLabel = 'Browse cells',
    active = true,
}) => {
    const [cameraOn, setCameraOn] = useState(true);
    const [cameraKey, setCameraKey] = useState(0);
    const [cameraError, setCameraError] = useState<{ kind: CameraScannerErrorKind; message: string } | null>(null);
    const [hasText, setHasText] = useState(false);
    const [lookingUp, setLookingUp] = useState<string | null>(null);
    const [status, setStatus] = useState<FinderStatus | null>(null);

    const inputRef = useRef<HTMLInputElement>(null);
    const lookupSeq = useRef(0);
    const plantsRef = useRef(currentRoomPlants);
    const onFoundRef = useRef(onFound);

    useEffect(() => {
        plantsRef.current = currentRoomPlants;
    }, [currentRoomPlants]);

    useEffect(() => {
        onFoundRef.current = onFound;
    }, [onFound]);

    // Redirect HID USB/Bluetooth keyboard-wedge bursts straight into the tag input
    // even if focus is on a button or the sheet body.
    useEffect(() => {
        if (!active) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (isEditableTarget(e.target)) return;
            if (e.key.length === 1 || WEDGE_SUFFIX_KEYS.has(e.key)) {
                inputRef.current?.focus();
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [active]);

    const resolveTag = useCallback(async (raw: string) => {
        const parsed = parseTagQuery(raw);
        if (parsed.kind === 'empty') return;
        if (parsed.kind === 'invalid') {
            beep('error');
            setStatus({
                kind: 'invalid',
                message: 'Not a Metrc tag. Scan a 24-character 1A4… barcode or enter the last 4–7 digits.',
            });
            return;
        }

        // 1. Check current room's loaded plants first (instant, zero network wait).
        const localPlants = plantsRef.current;
        if (localPlants && localPlants.length > 0) {
            const local = matchPlantByTag(localPlants, raw);
            if (local.kind === 'match') {
                beep('ok');
                setStatus(null);
                onFoundRef.current({
                    plant: local.plant,
                    roomId: currentRoomId,
                    roomName: currentRoomName,
                    isOtherRoom: false,
                });
                return;
            }
            if (local.kind === 'ambiguous') {
                beep('error');
                setStatus({
                    kind: 'ambiguous',
                    query: local.query,
                    matches: local.matches.map(plant => ({
                        plant,
                        roomId: currentRoomId,
                        roomName: currentRoomName,
                        isOtherRoom: false,
                    })),
                });
                return;
            }
        }

        // 2. Cross-room lookup on the backend.
        const seq = ++lookupSeq.current;
        setLookingUp(parsed.value);
        setStatus(null);
        try {
            const res = typeof apiService.findPlantByTag === 'function'
                ? await apiService.findPlantByTag(parsed.value)
                : { query: parsed.value, queryKind: parsed.kind, matches: [] };
            if (seq !== lookupSeq.current) return;
            setLookingUp(null);

            const matches: ScannedPlantMatch[] = (res?.matches ?? []).map(m => ({
                plant: m.plant,
                roomId: m.roomId,
                roomName: m.roomName,
                isOtherRoom: Boolean(currentRoomId && m.roomId !== currentRoomId),
            }));

            if (matches.length === 1) {
                beep('ok');
                onFoundRef.current(matches[0]);
                return;
            }
            if (matches.length > 1) {
                beep('error');
                setStatus({ kind: 'ambiguous', query: parsed.value, matches });
                return;
            }

            beep('error');
            setStatus({
                kind: 'not-found',
                query: parsed.value,
                displayTag: parsed.kind === 'full' ? shortTag(parsed.value) : `…${parsed.value}`,
            });
        } catch (e) {
            if (seq !== lookupSeq.current) return;
            setLookingUp(null);
            beep('error');
            setStatus({
                kind: 'error',
                message: e instanceof Error ? e.message : 'Could not look up that Metrc tag.',
            });
        }
    }, [currentRoomId, currentRoomName]);

    const submitInput = useCallback(() => {
        const el = inputRef.current;
        if (!el) return;
        const raw = el.value;
        if (!raw.trim()) return;
        el.value = '';
        setHasText(false);
        void resolveTag(raw);
    }, [resolveTag]);

    const handleCameraError = useCallback((kind: CameraScannerErrorKind, message: string) => {
        setCameraError({ kind, message });
        inputRef.current?.focus();
    }, []);

    const handleScanAgain = () => {
        lookupSeq.current++;
        setLookingUp(null);
        setStatus(null);
        if (inputRef.current) {
            inputRef.current.value = '';
            setHasText(false);
        }
        if (cameraOn && !cameraError) {
            setCameraKey(k => k + 1);
        } else {
            inputRef.current?.focus();
        }
    };

    const retryCamera = () => {
        setCameraError(null);
        setCameraOn(true);
        setCameraKey(k => k + 1);
    };

    const showCameraViewport = cameraOn && !cameraError && status?.kind !== 'ambiguous';

    return (
        <div className="pm-tag-finder" data-testid="metrc-tag-finder">
            {/* Live camera barcode scanner (degrades cleanly when unavailable/denied) */}
            {showCameraViewport && (
                <div className="pm-tag-camera-wrap">
                    <MetrcCameraScanner
                        key={cameraKey}
                        compact
                        hideOnError
                        onScan={(text) => { void resolveTag(text); }}
                        onError={handleCameraError}
                    />
                </div>
            )}

            {cameraOn && cameraError && (
                <div className="pm-tag-notice pm-tag-notice--warn" role="status" data-testid="camera-unavailable-notice">
                    <CameraOff size={16} className="shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                        <p className="pm-tag-notice-text">{cameraError.message}</p>
                        <button type="button" className="pm-tag-inline-link mt-1" onClick={retryCamera}>
                            Retry camera
                        </button>
                    </div>
                </div>
            )}

            {/* Uncontrolled HID wedge + manual tag / trailing-digits input */}
            <form
                className="pm-tag-form"
                onSubmit={(e) => {
                    e.preventDefault();
                    submitInput();
                }}
            >
                <div className="pm-tag-input-wrap">
                    <ScanBarcode size={18} className="pm-tag-input-icon" aria-hidden="true" />
                    <input
                        ref={inputRef}
                        type="text"
                        defaultValue=""
                        onInput={(e) => {
                            const v = e.currentTarget.value;
                            setHasText(v.trim().length > 0);
                            const norm = normalizeTag(v);
                            if (norm.length >= 24 && isMetrcTag(norm)) {
                                submitInput();
                            }
                        }}
                        onKeyDown={(e) => {
                            if (WEDGE_SUFFIX_KEYS.has(e.key)) {
                                e.preventDefault();
                                submitInput();
                            }
                        }}
                        placeholder="Scan tag or last 4–7 digits…"
                        aria-label="Metrc tag or last digits"
                        autoCapitalize="none"
                        autoCorrect="off"
                        autoComplete="off"
                        spellCheck={false}
                        inputMode="text"
                        enterKeyHint="search"
                        className="field-input pm-tag-input"
                    />
                </div>
                <button
                    type="submit"
                    className="btn-primary pm-tag-submit"
                    disabled={!hasText || !!lookingUp}
                >
                    Find
                </button>
            </form>

            <div className="pm-tag-helper-row">
                <span className="pm-tag-hint">
                    Works with camera, Bluetooth/USB scanner, or last 4–7 digits.
                </span>
                {!cameraError && (
                    <button
                        type="button"
                        className="pm-tag-cam-toggle"
                        onClick={() => setCameraOn(v => !v)}
                    >
                        {cameraOn ? <><CameraOff size={14} /> Hide camera</> : <><Camera size={14} /> Show camera</>}
                    </button>
                )}
            </div>

            {lookingUp && (
                <div className="pm-tag-notice pm-tag-notice--info" role="status" data-testid="tag-lookup-loading">
                    <Loader2 size={16} className="shrink-0 animate-spin" />
                    <span>Looking up {lookingUp.length > 7 ? shortTag(lookingUp) : `…${lookingUp}`} across rooms…</span>
                </div>
            )}

            {status?.kind === 'ambiguous' && (
                <div className="pm-tag-ambiguous" data-testid="tag-ambiguous-list">
                    <p className="text-xs font-semibold text-gray-700">
                        Multiple plants match <span className="font-mono">…{status.query}</span> — tap one:
                    </p>
                    <div className="pm-quicklog-list">
                        {status.matches.map(m => {
                            const tagText = m.plant.tag ?? (isMetrcTag(m.plant.label) ? m.plant.label : null);
                            return (
                                <button
                                    key={m.plant.id}
                                    type="button"
                                    className="pm-bench-row"
                                    onClick={() => {
                                        beep('ok');
                                        setStatus(null);
                                        onFound(m);
                                    }}
                                >
                                    <span className="pm-bench-coord">
                                        {m.plant.row != null && m.plant.col != null ? `R${m.plant.row + 1}·${m.plant.col + 1}` : 'Off'}
                                    </span>
                                    <span className="pm-bench-main">
                                        <span className="pm-bench-title">{m.plant.label}</span>
                                        <span className="pm-bench-sub">
                                            <span>{m.plant.strainName}</span>
                                            {m.roomName && <span>· {m.roomName}</span>}
                                            {m.plant.row == null && <span>· Not placed on grid</span>}
                                            {tagText && <span className="font-mono">· {shortTag(tagText)}</span>}
                                        </span>
                                    </span>
                                    {m.plant.activeIssues.length > 0 && (
                                        <span className="pm-bench-badge" style={{ background: '#E0604A' }}>
                                            {contaminantAbbrev(m.plant.activeIssues[0].contaminant)}
                                        </span>
                                    )}
                                    <ArrowRight size={16} className="pm-bench-chev" />
                                </button>
                            );
                        })}
                    </div>
                    <button type="button" className="btn-cancel pm-tap-btn w-full justify-center mt-2" onClick={handleScanAgain}>
                        <RefreshCw size={15} /> Scan again
                    </button>
                </div>
            )}

            {(status?.kind === 'not-found' || status?.kind === 'invalid' || status?.kind === 'error') && (
                <div className="pm-tag-notice pm-tag-notice--error" role="alert" data-testid="tag-not-found-notice">
                    <AlertCircle size={16} className="shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                        <p className="pm-tag-notice-text">
                            {status.kind === 'not-found'
                                ? `No live plant found for tag ${status.displayTag}.`
                                : status.message}
                        </p>
                        <div className="pm-tag-notice-actions">
                            <button type="button" className="btn-secondary pm-tag-action-btn" onClick={handleScanAgain}>
                                <RefreshCw size={14} /> Scan again
                            </button>
                            {onBrowse && (
                                <button type="button" className="btn-cancel pm-tag-action-btn" onClick={onBrowse}>
                                    {browseLabel}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};
