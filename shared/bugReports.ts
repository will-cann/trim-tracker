/**
 * Wire contract for in-app bug / feedback reports (migration 078): the
 * "Report a bug" modal and the AI's `report_bug` action post a
 * `BugReportSubmission` to `report-bug`; Settings → Bug reports lists
 * `BugReportSummary` rows. Pure types and constants only.
 */

export const BUG_SEVERITIES = ['blocking', 'annoying', 'idea'] as const;
export type BugSeverity = (typeof BUG_SEVERITIES)[number];

export const BUG_SEVERITY_LABELS: Record<BugSeverity, string> = {
    blocking: "Blocking — I can't get my work done",
    annoying: 'Annoying — there is a workaround',
    idea: 'Idea — a suggestion, not a bug',
};

export const BUG_STATUSES = ['open', 'triaged', 'closed'] as const;
export type BugStatus = (typeof BUG_STATUSES)[number];

export const BUG_SOURCES = ['form', 'ai'] as const;
export type BugSource = (typeof BUG_SOURCES)[number];

export const BUG_DESCRIPTION_MAX = 4000;
export const BUG_EXPECTED_MAX = 2000;
/** How many recent console errors / failed API calls ride along with a report. */
export const BUG_RECENT_ERRORS_MAX = 20;
export const BUG_ERROR_MESSAGE_MAX = 500;
/** Serialized size cap of the client state snapshot (`appState`), in characters of JSON. */
export const BUG_APP_STATE_MAX_CHARS = 8000;

export interface ClientErrorEntry {
    /** ISO timestamp. */
    at: string;
    kind: 'console' | 'error' | 'unhandledrejection' | 'api';
    message: string;
    /** For `api`: the function path; for `error`: the source file when known. */
    url?: string;
    /** For `api`: the HTTP status, or 0 for a network failure. */
    status?: number;
}

/** What the client captures silently when the report is filed. */
export interface BugReportContext {
    currentView?: string | null;
    pageUrl?: string | null;
    appVersion?: string | null;
    userAgent?: string | null;
    /** "1440x900" */
    viewport?: string | null;
    recentErrors?: ClientErrorEntry[];
    /**
     * A small snapshot of what the app had selected (there is no Redux store):
     * App.tsx publishes the ids it holds — active licence, conversation, trim
     * session, the open settings section, and so on. Free-form, JSON-serialisable.
     */
    appState?: Record<string, unknown> | null;
}

export interface BugReportScreenshot {
    mediaType: string;
    /** base64 image bytes (no data: prefix needed, but tolerated). */
    data: string;
    width?: number | null;
    height?: number | null;
    /** 'auto' = captured from the page when the form opened; 'upload' = the reporter picked a file. */
    origin?: 'auto' | 'upload';
}

export interface BugReportSubmission {
    description: string;
    expected?: string | null;
    severity: BugSeverity;
    source?: BugSource;
    context?: BugReportContext;
    screenshot?: BugReportScreenshot | null;
}

export interface BugReportCreated {
    id: string;
    /** Short human reference, e.g. "BR-3F9A2C1D". */
    reference: string;
    createdAt: string;
}

export interface BugReportSummary extends BugReportCreated {
    severity: BugSeverity;
    status: BugStatus;
    source: BugSource;
    description: string;
    expected: string | null;
    reporter: { userId: string | null; email: string | null; role: string | null };
    currentView: string | null;
    pageUrl: string | null;
    appVersion: string | null;
    userAgent: string | null;
    viewport: string | null;
    recentErrors: ClientErrorEntry[];
    appState: Record<string, unknown> | null;
    /** Signed, expiring URL of the screenshot, or null when none was attached. */
    screenshotUrl: string | null;
    screenshotOrigin: 'auto' | 'upload' | null;
    notifyStatus: string | null;
}

/** "BR-" + the first 8 hex digits of the row id, upper-cased. */
export function bugReference(id: string): string {
    return `BR-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
}
