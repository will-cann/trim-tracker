import type { BugReportContext, BugReportCreated, BugReportSubmission } from '../../shared/bugReports';
import { apiService } from '../services/apiService';
import { recentClientErrors } from './clientErrorLog';

/**
 * Silent context for a bug report: where the person was, which build they
 * ran, their browser and viewport, and the recent-error ring buffer. Who they
 * are is added server-side from the auth token.
 */

/** Build identity: Netlify's COMMIT_REF via vite.config `define`, else the mode ("dev"). */
export const APP_VERSION: string = (() => {
    const commit = String(import.meta.env.VITE_APP_COMMIT ?? '').trim();
    const mode = import.meta.env.MODE ?? 'production';
    return commit ? `${commit.slice(0, 12)} (${mode})` : mode;
})();

let currentView: string | null = null;
let appState: Record<string, unknown> | null = null;

/** App.tsx keeps this in step with its `currentView`, so reports filed from anywhere know the screen. */
export function setCurrentViewForReports(view: string | null): void {
    currentView = view;
}

/**
 * There is no Redux store; App.tsx publishes the ids it holds (active licence,
 * conversation, trim session, …) so a report says what was selected. Keep it
 * small and JSON-serialisable; the server caps it at BUG_APP_STATE_MAX_CHARS.
 */
export function setAppStateForReports(state: Record<string, unknown> | null): void {
    appState = state;
}

export function collectBugReportContext(): BugReportContext {
    const hasWindow = typeof window !== 'undefined';
    return {
        currentView,
        pageUrl: hasWindow ? window.location.href : null,
        appVersion: APP_VERSION,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
        viewport: hasWindow ? `${window.innerWidth}x${window.innerHeight}` : null,
        recentErrors: recentClientErrors(),
        appState: appState ? { ...appState, currentView } : (currentView ? { currentView } : null),
    };
}

/** Files a report with the context attached. Used by the modal and the AI's `report_bug` action. */
export function submitBugReport(input: Omit<BugReportSubmission, 'context'>): Promise<BugReportCreated> {
    return apiService.reportBug({ ...input, context: collectBugReportContext() });
}
