-- ============================================================================
-- Migration 071: Manifest picker usage visibility & outcome tracking
-- ============================================================================
-- Records every manifest picker order session (`manifest_sessions`) and every
-- picker / T3 / document-parse event (`manifest_events`) so operators and
-- NeuroCann can measure adoption, pick speed, and errors caught before
-- manifesting.
--
-- Multi-tenant via company_id. `is_sample = true` isolates bundled sample
-- orders (Proper-4934) so they never inflate outcome metrics.
--
-- Run: node scripts/run-migration.mjs migrations/071_manifest_sessions.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS manifest_sessions (
    id UUID PRIMARY KEY,
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,

    order_number TEXT,
    buyer TEXT,
    buyer_license VARCHAR(64),
    source_name TEXT,
    source_kind VARCHAR(20) NOT NULL DEFAULT 'csv'
        CHECK (source_kind IN ('pdf', 'image', 'csv', 'paste', 'sample')),
    is_sample BOOLEAN NOT NULL DEFAULT false,
    device_layout VARCHAR(16)
        CHECK (device_layout IS NULL OR device_layout IN ('phone', 'laptop')),

    status VARCHAR(24) NOT NULL DEFAULT 'picking'
        CHECK (status IN ('picking', 'checked', 'validated', 'exported', 'emailed', 'submitted')),

    loaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    first_scan_at TIMESTAMPTZ,
    last_scan_at TIMESTAMPTZ,
    first_checked_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,

    lines_count INT NOT NULL DEFAULT 0,
    lines_complete INT NOT NULL DEFAULT 0,
    packages_expected INT NOT NULL DEFAULT 0,
    packages_scanned INT NOT NULL DEFAULT 0,
    units_expected INT NOT NULL DEFAULT 0,
    units_scanned INT NOT NULL DEFAULT 0,
    wholesale_value NUMERIC(12, 2),
    origin_licenses JSONB NOT NULL DEFAULT '[]'::jsonb,
    scan_sources JSONB NOT NULL DEFAULT '{}'::jsonb,

    -- Metrc reconciliation & errors caught before manifesting.
    -- `issues_caught_counts` keeps the high-water count per issue type so fixing
    -- a bad case and re-checking preserves the prevented-error outcome.
    metrc_checks_count INT NOT NULL DEFAULT 0,
    metrc_packages_checked INT NOT NULL DEFAULT 0,
    metrc_packages_clean INT NOT NULL DEFAULT 0,
    latest_bad_count INT NOT NULL DEFAULT 0,
    latest_warn_count INT NOT NULL DEFAULT 0,
    issues_caught_total INT NOT NULL DEFAULT 0,
    issues_caught_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
    issues_resolved BOOLEAN NOT NULL DEFAULT false,
    scan_warnings_count INT NOT NULL DEFAULT 0,
    scan_rejects_count INT NOT NULL DEFAULT 0,

    -- Delivery / transfer outcomes
    exports_count INT NOT NULL DEFAULT 0,
    emails_sent_count INT NOT NULL DEFAULT 0,
    validations_count INT NOT NULL DEFAULT 0,
    validations_failed_count INT NOT NULL DEFAULT 0,
    transfers_submitted_count INT NOT NULL DEFAULT 0,
    manifest_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_manifest_sessions_company_loaded
    ON manifest_sessions(company_id, loaded_at DESC);

CREATE INDEX IF NOT EXISTS idx_manifest_sessions_company_real
    ON manifest_sessions(company_id, loaded_at DESC)
    WHERE NOT is_sample;

-- Append-only event stream written by both the manifest Netlify functions
-- (guaranteed server-side visibility) and client milestones. `session_id` is
-- intentionally not a hard foreign key so a server-side call that arrives
-- before the client's async order_loaded upsert is never rejected.
CREATE TABLE IF NOT EXISTS manifest_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    session_id UUID,

    event_type VARCHAR(48) NOT NULL,
    order_number TEXT,
    license_number VARCHAR(64),
    ok BOOLEAN NOT NULL DEFAULT true,
    duration_ms INT,
    error_code VARCHAR(64),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_manifest_events_company_created
    ON manifest_events(company_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_manifest_events_session
    ON manifest_events(session_id, created_at ASC)
    WHERE session_id IS NOT NULL;
