-- ============================================================================
-- Migration 074: Metrc writer seats, per-user Metrc connections, read scoping
-- ============================================================================
-- users.metrc_write_seat marks the named users a company pays a Metrc writer
-- seat for (toggled only through billing-metrc-seats). license_scope (NULL =
-- every company licence) and can_view_financials drive the read-scoping and
-- wholesale redaction in the get-* endpoints. trimmer_profiles carries the
-- same fields so invites can pre-set them before the user signs in.
--
-- metrc_connections gains a scope: 'company' (the shared read key, one per
-- company) or 'user' (a writer's own Metrc login, one per user). The old
-- UNIQUE(company_id) is replaced by two partial unique indexes so both can
-- coexist. t3_seat_registered records whether NeuroCann's T3+ org minted the
-- key (a seat we pay for) versus a pasted BYO key.
--
-- Backfill: admins and directors can already see wholesale pricing today, so
-- can_view_financials = TRUE for them on both tables.
--
-- Idempotent: safe to re-run.
--
-- Run: node scripts/run-migration.mjs migrations/074_metrc_writer_seats_and_permissions.sql
-- ============================================================================

-- users --------------------------------------------------------------------
ALTER TABLE users ADD COLUMN IF NOT EXISTS metrc_write_seat BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS metrc_seat_granted_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS metrc_seat_granted_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS license_scope TEXT[];
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_view_financials BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_users_metrc_write_seat
    ON users(company_id) WHERE metrc_write_seat = TRUE;

UPDATE users SET can_view_financials = TRUE
 WHERE role IN ('admin', 'director') AND can_view_financials = FALSE;

-- trimmer_profiles ----------------------------------------------------------
ALTER TABLE trimmer_profiles ADD COLUMN IF NOT EXISTS metrc_write_seat_requested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE trimmer_profiles ADD COLUMN IF NOT EXISTS license_scope TEXT[];
ALTER TABLE trimmer_profiles ADD COLUMN IF NOT EXISTS can_view_financials BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE trimmer_profiles SET can_view_financials = TRUE
 WHERE role IN ('admin', 'director') AND can_view_financials = FALSE;

-- metrc_connections ---------------------------------------------------------
ALTER TABLE metrc_connections ADD COLUMN IF NOT EXISTS scope VARCHAR(16) NOT NULL DEFAULT 'company';
ALTER TABLE metrc_connections DROP CONSTRAINT IF EXISTS metrc_connections_scope_check;
ALTER TABLE metrc_connections ADD CONSTRAINT metrc_connections_scope_check CHECK (scope IN ('company', 'user'));
ALTER TABLE metrc_connections ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE metrc_connections ADD COLUMN IF NOT EXISTS t3_seat_registered BOOLEAN NOT NULL DEFAULT FALSE;

-- One shared company connection, plus one personal connection per writer.
ALTER TABLE metrc_connections DROP CONSTRAINT IF EXISTS metrc_connections_company_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_metrc_conn_company
    ON metrc_connections(company_id) WHERE scope = 'company';
CREATE UNIQUE INDEX IF NOT EXISTS idx_metrc_conn_user
    ON metrc_connections(company_id, user_id) WHERE scope = 'user';
