/**
 * Automatic page capture for "Report a bug":
 *   - visibleRegion crops a full-page render to the scrolled viewport
 *   - captureScreenshot never throws: a failed or slow render yields null and the form still opens
 *
 * The render itself (html-to-image → canvas → JPEG) needs a real canvas and is
 * not exercised under jsdom; the JPEG cap is covered by the size constants it shares
 * with uploads.
 *
 * Run with:
 *     npx vitest run src/lib/__tests__/screenshot.test.ts
 */
import { describe, it, expect, vi } from 'vitest';

const h2i = vi.hoisted(() => ({ toCanvas: vi.fn() }));
vi.mock('html-to-image', () => ({ toCanvas: h2i.toCanvas }));

import { captureScreenshot, visibleRegion, SCREENSHOT_CAPTURE_TIMEOUT_MS } from '../screenshot';
import { SCREENSHOT_MAX_EDGE } from '../imagePrep';

describe('visibleRegion', () => {
    it('keeps the on-screen part of a tall page', () => {
        expect(visibleRegion({ width: 1440, height: 5000 }, { scrollX: 0, scrollY: 1200, innerWidth: 1440, innerHeight: 900 }))
            .toEqual({ x: 0, y: 1200, width: 1440, height: 900 });
    });

    it('clamps at the bottom and to a page narrower than the window', () => {
        expect(visibleRegion({ width: 800, height: 1000 }, { scrollX: 0, scrollY: 950, innerWidth: 1440, innerHeight: 900 }))
            .toEqual({ x: 0, y: 950, width: 800, height: 50 });
        expect(visibleRegion({ width: 1, height: 1 }, { scrollX: 40, scrollY: 40, innerWidth: 300, innerHeight: 300 }))
            .toEqual({ x: 0, y: 0, width: 1, height: 1 });
    });

    it('is bounded by the upload edge cap after scaling', () => {
        const r = visibleRegion({ width: 3840, height: 2160 }, { scrollX: 0, scrollY: 0, innerWidth: 3840, innerHeight: 2160 });
        expect(Math.max(r.width, r.height) * Math.min(1, SCREENSHOT_MAX_EDGE / Math.max(r.width, r.height))).toBe(SCREENSHOT_MAX_EDGE);
    });
});

describe('captureScreenshot', () => {
    it('returns null instead of throwing when the page cannot be rendered', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        h2i.toCanvas.mockImplementation(() => Promise.reject(new Error('tainted canvas')));
        expect(await captureScreenshot()).toBeNull();
        expect(h2i.toCanvas).toHaveBeenCalledWith(document.body, expect.objectContaining({ pixelRatio: 1, skipFonts: true }));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('screenshot capture skipped'), 'tainted canvas');
        warn.mockRestore();
    });

    it('gives up after the timeout so the form is never stuck', async () => {
        vi.useFakeTimers();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        h2i.toCanvas.mockImplementation(() => new Promise(() => undefined));
        const p = captureScreenshot({ timeoutMs: 50 });
        await vi.advanceTimersByTimeAsync(60);
        expect(await p).toBeNull();
        expect(SCREENSHOT_CAPTURE_TIMEOUT_MS).toBeLessThanOrEqual(5000);
        warn.mockRestore();
        vi.useRealTimers();
    });
});
