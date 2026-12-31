-- ============================================================================
-- Migration 078: In-app bug / feedback reports
-- ============================================================================
-- "Report a bug" in the sidebar (and the AI's `report_bug` action) files one
-- row here per report. The person types what happened, what they expected
-- and how bad it is; the client silently attaches where they were (view,
-- URL), the build they ran, their browser/viewport and the last console
-- errors / failed API calls from an in-memory ring buffer. Who filed it comes
-- from the auth context, never the body.
--
-- The screenshot (captured from the page when the form opens, or a file the
-- reporter picked instead) is stored the way profile pictures are (migration
-- 076): one row of bytes per report, downsized client-side, served through a
-- signed expiring URL (netlify/functions/bug-report-screenshot.ts) so an
-- <img src> works without a Bearer token. utils/bugReports.ts is the only
-- reader/writer of both tables.
--
-- The reference shown to the reporter ("BR-3F9A2C1D") is the first 8 hex
-- digits of `id`, so it needs no column of its own.
--
-- Run: node scripts/run-migration.mjs migrations/078_bug_reports.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS bug_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    -- Snapshot of who filed it, so the report still reads after a user row changes or goes.
    user_email VARCHAR(255),
    user_role VARCHAR(32),
    severity VARCHAR(12) NOT NULL CHECK (severity IN ('blocking', 'annoying', 'idea')),
    description TEXT NOT NULL,
    expected TEXT,
    status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'closed')),
    -- 'form' = the Report a bug modal, 'ai' = the chat's report_bug action.
    source VARCHAR(16) NOT NULL DEFAULT 'form' CHECK (source IN ('form', 'ai')),
    -- Context the client captured when the report was filed.
    current_view VARCHAR(64),
    page_url TEXT,
    app_version VARCHAR(80),
    user_agent TEXT,
    viewport VARCHAR(40),
    -- Last ~20 console errors / failed API calls: [{ at, kind, message, url?, status? }]
    recent_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- What the app had selected when the report was filed (active licence, conversation, session, …).
    app_state JSONB,
    -- Outcome of the notification email ('sent' | 'failed' | 'skipped'), for debugging delivery.
    notify_status VARCHAR(16),
    notify_error TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bug_reports_company_created
    ON bug_reports (company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bug_report_screenshots (
    report_id UUID PRIMARY KEY REFERENCES bug_reports(id) ON DELETE CASCADE,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    media_type VARCHAR(40) NOT NULL,
    width INTEGER CHECK (width IS NULL OR width > 0),
    height INTEGER CHECK (height IS NULL OR height > 0),
    byte_size INTEGER NOT NULL CHECK (byte_size > 0),
    data BYTEA NOT NULL,
    -- 'auto' = captured from the page when the form opened; 'upload' = the reporter picked a file.
    origin VARCHAR(12) NOT NULL DEFAULT 'upload' CHECK (origin IN ('auto', 'upload')),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bug_report_screenshots_company
    ON bug_report_screenshots (company_id);
