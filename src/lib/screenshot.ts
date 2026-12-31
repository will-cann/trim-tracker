import { toCanvas } from 'html-to-image';
import { blobToBase64, SCREENSHOT_MAX_BYTES, SCREENSHOT_MAX_EDGE, type PreparedAvatar } from './imagePrep';

/**
 * Captures what the person is looking at when they open "Report a bug", so
 * the report carries the screen without them having to take a screenshot.
 *
 * html-to-image renders the live DOM into a canvas (no browser permission
 * prompt, unlike getDisplayMedia). The capture is taken before the form
 * opens, so the form itself is never in it. Nothing is blurred or omitted:
 * the app has no password inputs (Auth0 hosts sign-in), and the reporter sees
 * the preview and can untick "Include screenshot" before anything is sent.
 *
 * The render covers the whole page; it is cropped to the visible viewport,
 * then capped like an uploaded screenshot: ≤ 1600 px on the long edge, JPEG
 * ~0.8, under ~900 KB. Returns null when the page can't be rendered (very old
 * browser, tainted canvas, timeout) so the form still opens.
 */

export const SCREENSHOT_CAPTURE_TIMEOUT_MS = 4000;
const JPEG_QUALITY_STEPS = [0.8, 0.7, 0.6, 0.5];
const TRANSPARENT_PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export interface CaptureOptions {
    /** Defaults to document.body. */
    node?: HTMLElement;
    timeoutMs?: number;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`screenshot capture timed out after ${ms} ms`)), ms);
        p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
    });
}

export interface CropRegion { x: number; y: number; width: number; height: number }

/** The part of a full-page render that is on screen right now. */
export function visibleRegion(source: { width: number; height: number }, view: { scrollX: number; scrollY: number; innerWidth: number; innerHeight: number }): CropRegion {
    const x = Math.min(Math.max(0, Math.round(view.scrollX)), Math.max(0, source.width - 1));
    const y = Math.min(Math.max(0, Math.round(view.scrollY)), Math.max(0, source.height - 1));
    return { x, y, width: Math.max(1, Math.min(view.innerWidth, source.width - x)), height: Math.max(1, Math.min(view.innerHeight, source.height - y)) };
}

/** Crops a rendered canvas to `crop`, scales it down to the upload cap and encodes it as JPEG. Exported for tests. */
export async function encodeCanvas(source: HTMLCanvasElement, crop?: CropRegion): Promise<PreparedAvatar> {
    const region = crop ?? { x: 0, y: 0, width: source.width, height: source.height };
    const scale = Math.min(1, SCREENSHOT_MAX_EDGE / Math.max(region.width, region.height, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(region.width * scale));
    canvas.height = Math.max(1, Math.round(region.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, region.x, region.y, region.width, region.height, 0, 0, canvas.width, canvas.height);

    let blob: Blob | null = null;
    for (const quality of JPEG_QUALITY_STEPS) {
        blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', quality));
        if (blob && blob.size <= SCREENSHOT_MAX_BYTES) break;
    }
    if (!blob) throw new Error('canvas could not be encoded');
    if (blob.size > SCREENSHOT_MAX_BYTES) throw new Error(`screenshot is ${Math.round(blob.size / 1024)} KB after resizing`);
    return {
        mediaType: 'image/jpeg',
        data: await blobToBase64(blob),
        width: canvas.width,
        height: canvas.height,
        previewUrl: URL.createObjectURL(blob),
    };
}

/** Renders the page to a capped JPEG, or null when that isn't possible here. */
export async function captureScreenshot(opts: CaptureOptions = {}): Promise<PreparedAvatar | null> {
    if (typeof document === 'undefined' || typeof HTMLCanvasElement === 'undefined') return null;
    const node = opts.node ?? document.body;
    if (!node) return null;
    try {
        const rendered = await withTimeout(
            toCanvas(node, {
                pixelRatio: 1,
                cacheBust: false,
                // Embedding web fonts re-fetches every face; the fallback font is fine for a bug report.
                skipFonts: true,
                backgroundColor: '#ffffff',
                // A cross-origin picture that refuses CORS (an Auth0 avatar, say) must not sink the whole capture.
                imagePlaceholder: TRANSPARENT_PIXEL,
            }),
            opts.timeoutMs ?? SCREENSHOT_CAPTURE_TIMEOUT_MS,
        );
        // The render is the whole page; keep what is on screen.
        return await encodeCanvas(rendered, visibleRegion(rendered, window));
    } catch (err) {
        console.warn('[report-bug] screenshot capture skipped:', err instanceof Error ? err.message : String(err));
        return null;
    }
}
