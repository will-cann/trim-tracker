import { BUG_ERROR_MESSAGE_MAX, BUG_RECENT_ERRORS_MAX, type ClientErrorEntry } from '../../shared/bugReports';

/**
 * A small in-memory ring buffer of what went wrong recently in this tab:
 * uncaught errors, unhandled promise rejections, `console.error` calls and
 * failed API calls (`fetchWithAuth` reports those). "Report a bug" attaches
 * the buffer so a report carries the evidence without the person having to
 * open devtools. Nothing here leaves the browser until they file a report.
 */

const buffer: ClientErrorEntry[] = [];
let installed = false;

export const CLIENT_ERROR_CAPACITY = BUG_RECENT_ERRORS_MAX;

function describe(value: unknown): string {
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (typeof value === 'string') return value;
    if (value === undefined) return 'undefined';
    if (value === null) return 'null';
    try {
        const json = JSON.stringify(value);
        return json === undefined ? String(value) : json;
    } catch {
        return String(value);
    }
}

/** Append one entry, evicting the oldest once the buffer is full. */
export function recordClientError(entry: Omit<ClientErrorEntry, 'at'> & { at?: string }): void {
    const message = entry.message.replace(/\s+/g, ' ').trim().slice(0, BUG_ERROR_MESSAGE_MAX);
    if (!message) return;
    const full: ClientErrorEntry = { ...entry, at: entry.at ?? new Date().toISOString(), message };
    buffer.push(full);
    if (buffer.length > CLIENT_ERROR_CAPACITY) buffer.splice(0, buffer.length - CLIENT_ERROR_CAPACITY);
}

/** A failed API call: a non-2xx answer or a network error (status 0). */
export function recordApiFailure(url: string, status: number, detail?: string): void {
    const path = url.split('?')[0];
    recordClientError({ kind: 'api', url: path, status, message: detail ? `${status || 'network'} ${detail}` : `${status || 'network error'} ${path.split('/').pop() ?? path}` });
}

/** Oldest first; a copy, so callers can't mutate the buffer. */
export function recentClientErrors(): ClientErrorEntry[] {
    return buffer.slice();
}

/** Test hook. */
export function clearClientErrors(): void {
    buffer.length = 0;
}

/**
 * Hook window errors, unhandled rejections and console.error. Idempotent;
 * returns an uninstaller for tests. Console output itself is untouched.
 */
export function installClientErrorCapture(target: Window = window): () => void {
    if (installed) return () => undefined;
    installed = true;

    const onError = (e: ErrorEvent) => {
        const where = e.filename ? `${e.filename.split('/').pop()}:${e.lineno}` : undefined;
        recordClientError({ kind: 'error', message: e.error ? describe(e.error) : e.message || 'Script error', url: where });
    };
    const onRejection = (e: PromiseRejectionEvent) => {
        recordClientError({ kind: 'unhandledrejection', message: describe(e.reason) });
    };
    target.addEventListener('error', onError);
    target.addEventListener('unhandledrejection', onRejection);

    const original = console.error;
    const patched = (...args: unknown[]) => {
        try {
            recordClientError({ kind: 'console', message: args.map(describe).join(' ') });
        } catch { /* never let logging throw */ }
        original.apply(console, args);
    };
    console.error = patched;

    return () => {
        target.removeEventListener('error', onError);
        target.removeEventListener('unhandledrejection', onRejection);
        if (console.error === patched) console.error = original;
        installed = false;
    };
}
