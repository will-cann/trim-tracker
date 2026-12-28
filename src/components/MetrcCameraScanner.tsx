import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { Flashlight, FlashlightOff } from 'lucide-react';

export type CameraScannerErrorKind = 'permission' | 'not-found' | 'unavailable';

export interface MetrcCameraScannerProps {
    onScan: (text: string) => void;
    /** Ignore the same value re-read within this window (ms). */
    dedupeMs?: number;
    /** Optional compact aspect ratio for bottom sheets on small phones. */
    compact?: boolean;
    /** Called when camera initialization fails (permission denied, missing device, or no mediaDevices API). */
    onError?: (kind: CameraScannerErrorKind, message: string) => void;
    /** When true and camera fails, returns null so the parent can render its own inline fallback without a large black box. */
    hideOnError?: boolean;
}

const hints = new Map<DecodeHintType, unknown>();
hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.QR_CODE,
    BarcodeFormat.DATA_MATRIX,
]);
hints.set(DecodeHintType.TRY_HARDER, true);

/**
 * Rear-camera barcode scanner shared by the Manifest picker and Plant Map.
 * Metrc tags carry a 1D Code 128 barcode of the 24-character label; QR and
 * DataMatrix are included for other facility label formats.
 */
export function MetrcCameraScanner({
    onScan,
    dedupeMs = 2500,
    compact = false,
    onError,
    hideOnError = false,
}: MetrcCameraScannerProps) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const controlsRef = useRef<IScannerControls | null>(null);
    const lastRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
    const onScanRef = useRef(onScan);
    const onErrorRef = useRef(onError);
    const [error, setError] = useState<string | null>(null);
    const [torch, setTorch] = useState<boolean | null>(null);
    const [flash, setFlash] = useState(false);

    useEffect(() => {
        onScanRef.current = onScan;
    }, [onScan]);

    useEffect(() => {
        onErrorRef.current = onError;
    }, [onError]);

    useEffect(() => {
        const video = videoRef.current;
        if (!video) return;
        let cancelled = false;

        const fail = (kind: CameraScannerErrorKind, message: string) => {
            if (cancelled) return;
            setError(message);
            onErrorRef.current?.(kind, message);
        };

        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            fail('unavailable', 'Camera unavailable on this device. Use a barcode scanner or type the tag below.');
            return;
        }

        let reader: BrowserMultiFormatReader;
        try {
            reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120, delayBetweenScanSuccess: 400 });
        } catch {
            fail('unavailable', 'Could not start the camera. Type or paste the tag below.');
            return;
        }

        reader
            .decodeFromVideoDevice(undefined, video, (result) => {
                if (!result || cancelled) return;
                const text = result.getText();
                const now = Date.now();
                const last = lastRef.current;
                if (text === last.text && now - last.at < dedupeMs) return;
                lastRef.current = { text, at: now };
                navigator.vibrate?.(60);
                setFlash(true);
                setTimeout(() => setFlash(false), 180);
                onScanRef.current(text);
            })
            .then((controls) => {
                if (cancelled) {
                    controls.stop();
                    return;
                }
                controlsRef.current = controls;
                setTorch(controls.switchTorch ? false : null);
            })
            .catch((err: unknown) => {
                const name = (err as Error)?.name;
                if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
                    fail('permission', 'Camera permission denied. Allow camera access in your browser settings, or type the tag below.');
                } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
                    fail('not-found', 'No camera found on this device. Type or paste the tag below.');
                } else {
                    fail('unavailable', 'Could not start the camera. Type or paste the tag below.');
                }
            });

        return () => {
            cancelled = true;
            controlsRef.current?.stop();
            controlsRef.current = null;
        };
    }, [dedupeMs]);

    const toggleTorch = async () => {
        const c = controlsRef.current;
        if (!c?.switchTorch || torch === null) return;
        try {
            await c.switchTorch(!torch);
            setTorch(!torch);
        } catch {
            setTorch(null);
        }
    };

    if (error && hideOnError) return null;

    return (
        <div className={`relative overflow-hidden rounded-2xl bg-black ${compact ? 'aspect-[16/10]' : 'aspect-[4/3]'}`}>
            <video ref={videoRef} className="h-full w-full object-cover" muted playsInline autoPlay />
            {!error && (
                <>
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <div
                            className={`h-[38%] w-[86%] rounded-xl border-2 transition-colors ${flash ? 'border-emerald-400 bg-emerald-400/20' : 'border-white/80'}`}
                        />
                    </div>
                    <p className="pointer-events-none absolute bottom-2 inset-x-0 text-center text-xs text-white/90 px-2">
                        Line up the Metrc barcode inside the box
                    </p>
                </>
            )}
            {torch !== null && !error && (
                <button
                    type="button"
                    onClick={toggleTorch}
                    aria-label="Toggle flashlight"
                    className="absolute top-2 right-2 h-11 w-11 inline-flex items-center justify-center rounded-full bg-black/50 text-white"
                >
                    {torch ? <FlashlightOff className="h-5 w-5" /> : <Flashlight className="h-5 w-5" />}
                </button>
            )}
            {error && (
                <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-white bg-gray-900/90">
                    {error}
                </div>
            )}
        </div>
    );
}
