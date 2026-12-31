/**
 * Recent-error ring buffer behind "Report a bug":
 *   - keeps the newest 20, oldest first
 *   - captures window errors, unhandled rejections, console.error and failed API calls
 *   - fetchWithAuth records non-2xx answers and network failures
 *   - collectBugReportContext carries the view, URL, build, viewport and the buffer
 *
 * Run with:
 *     npx vitest run src/lib/__tests__/clientErrorLog.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
    CLIENT_ERROR_CAPACITY, clearClientErrors, installClientErrorCapture, recentClientErrors, recordApiFailure, recordClientError,
} from '../clientErrorLog';
import { collectBugReportContext, setCurrentViewForReports, APP_VERSION } from '../bugReport';
import { fetchWithAuth } from '../../services/apiService';

beforeEach(() => clearClientErrors());

describe('ring buffer', () => {
    it('keeps only the newest entries, oldest first, and stamps a time', () => {
        for (let i = 0; i < CLIENT_ERROR_CAPACITY + 5; i++) recordClientError({ kind: 'console', message: `e${i}` });
        const all = recentClientErrors();
        expect(all).toHaveLength(CLIENT_ERROR_CAPACITY);
        expect(all[0].message).toBe('e5');
        expect(all.at(-1)!.message).toBe(`e${CLIENT_ERROR_CAPACITY + 4}`);
        expect(Number.isNaN(Date.parse(all[0].at))).toBe(false);
    });

    it('collapses whitespace, caps the message and ignores blanks', () => {
        recordClientError({ kind: 'console', message: '  a \n b  ' });
        recordClientError({ kind: 'console', message: '   ' });
        recordClientError({ kind: 'console', message: 'x'.repeat(1000) });
        const all = recentClientErrors();
        expect(all).toHaveLength(2);
        expect(all[0].message).toBe('a b');
        expect(all[1].message).toHaveLength(500);
    });

    it('returns a copy', () => {
        recordClientError({ kind: 'console', message: 'one' });
        recentClientErrors().length = 0;
        expect(recentClientErrors()).toHaveLength(1);
    });

    it('records failed API calls with the function path, not the query string', () => {
        recordApiFailure('/.netlify/functions/update-harvest?id=1', 500);
        recordApiFailure('/.netlify/functions/get-rooms', 0, 'Failed to fetch');
        expect(recentClientErrors()).toMatchObject([
            { kind: 'api', url: '/.netlify/functions/update-harvest', status: 500, message: '500 update-harvest' },
            { kind: 'api', url: '/.netlify/functions/get-rooms', status: 0, message: 'network Failed to fetch' },
        ]);
    });
});

describe('global capture', () => {
    let uninstall: () => void;
    let underlying: ReturnType<typeof vi.fn<(...data: unknown[]) => void>>;
    const originalConsoleError = console.error;
    beforeEach(() => {
        underlying = vi.fn<(...data: unknown[]) => void>();
        console.error = underlying;
        uninstall = installClientErrorCapture();
    });
    afterEach(() => {
        uninstall();
        console.error = originalConsoleError;
    });

    it('hooks window errors, unhandled rejections and console.error, leaving console output intact', () => {
        window.dispatchEvent(new ErrorEvent('error', { message: 'boom', filename: 'https://app/assets/index-abc.js', lineno: 12, error: new TypeError('boom') }));
        window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: new Error('nope') }));
        console.error('Error submitting session:', { code: 42 });
        expect(recentClientErrors()).toMatchObject([
            { kind: 'error', message: 'TypeError: boom', url: 'index-abc.js:12' },
            { kind: 'unhandledrejection', message: 'Error: nope' },
            { kind: 'console', message: 'Error submitting session: {"code":42}' },
        ]);
        expect(underlying).toHaveBeenCalledWith('Error submitting session:', { code: 42 });
    });

    it('is idempotent and the uninstaller restores console.error', () => {
        const patched = console.error;
        expect(installClientErrorCapture()).toBeTypeOf('function');
        expect(console.error).toBe(patched);
        uninstall();
        console.error('after');
        expect(recentClientErrors()).toHaveLength(0);
        uninstall = () => undefined;
    });
});

describe('fetchWithAuth', () => {
    const originalFetch = globalThis.fetch;
    afterEach(() => { globalThis.fetch = originalFetch; });

    it('records non-2xx answers and network failures, and passes the response through', async () => {
        globalThis.fetch = vi.fn().mockResolvedValue(new Response('{"error":"x"}', { status: 500 }));
        const res = await fetchWithAuth('/.netlify/functions/update-harvest?id=1', { method: 'POST' });
        expect(res.status).toBe(500);
        globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
        await expect(fetchWithAuth('/.netlify/functions/get-rooms')).rejects.toThrow('Failed to fetch');
        globalThis.fetch = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
        await fetchWithAuth('/.netlify/functions/get-rooms');
        expect(recentClientErrors()).toMatchObject([
            { kind: 'api', status: 500, url: '/.netlify/functions/update-harvest' },
            { kind: 'api', status: 0, url: '/.netlify/functions/get-rooms' },
        ]);
    });
});

describe('collectBugReportContext', () => {
    it('carries the current view, URL, build, viewport and the buffer', () => {
        setCurrentViewForReports('harvests');
        recordApiFailure('/.netlify/functions/update-harvest', 500);
        const ctx = collectBugReportContext();
        expect(ctx.currentView).toBe('harvests');
        expect(ctx.pageUrl).toBe(window.location.href);
        expect(ctx.appVersion).toBe(APP_VERSION);
        expect(ctx.viewport).toMatch(/^\d+x\d+$/);
        expect(ctx.userAgent).toBe(navigator.userAgent);
        expect(ctx.recentErrors).toHaveLength(1);
        setCurrentViewForReports(null);
        expect(collectBugReportContext().currentView).toBeNull();
    });
});
