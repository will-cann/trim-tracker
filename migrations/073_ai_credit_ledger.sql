-- ============================================================================
-- Migration 073: AI credit grants and ledger
-- ============================================================================
-- ai_credit_grants are the buckets credits arrive in (trial, monthly
-- allowance, purchased packs, auto-reload, admin adjustments). Each keeps its
-- own remaining balance and expiry so consumption can burn FIFO by expiry
-- (trial → expiring monthly → rollover top-ups). idempotency_key makes grants
-- replay-safe ('trial:<companyId>', 'inv:<providerInvoiceId>', ...).
--
-- ai_credit_ledger is the append-only audit trail: one 'reserve' row when a
-- metered AI call starts, one 'settle' (or 'release') row when it ends, plus
-- 'grant' / 'expire' / 'refund' rows. `shadow = true` rows are logged for
-- calibration but never reduce grants (BILLING_SHADOW_MODE). `settled` on a
-- reserve row lets the stale-reservation reaper find calls whose Lambda died.
--
-- All amounts are BIGINT microcredits (1 credit = 1,000 microcredits).
--
-- Idempotent: safe to re-run.
--
-- Run: node scripts/run-migration.mjs migrations/073_ai_credit_ledger.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS ai_credit_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

    source_type VARCHAR(24) NOT NULL
        CHECK (source_type IN ('trial', 'plan_monthly', 'topup_pack', 'auto_reload', 'admin_adjustment')),
    idempotency_key TEXT UNIQUE,
    invoice_id UUID REFERENCES billing_invoices(id) ON DELETE SET NULL,

    initial_microcredits BIGINT NOT NULL,
    remaining_microcredits BIGINT NOT NULL CHECK (remaining_microcredits >= 0),

    expires_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- FIFO consumption order over live buckets only.
CREATE INDEX IF NOT EXISTS idx_ai_credit_grants_live
    ON ai_credit_grants(company_id, expires_at NULLS LAST, created_at)
    WHERE remaining_microcredits > 0;

CREATE TABLE IF NOT EXISTS ai_credit_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,

    request_id UUID NOT NULL,
    entry_type VARCHAR(16) NOT NULL
        CHECK (entry_type IN ('grant', 'reserve', 'settle', 'release', 'expire', 'refund')),
    workflow VARCHAR(40),
    model VARCHAR(64),

    input_tokens INT,
    output_tokens INT,
    cache_read_tokens INT,
    cache_write_tokens INT,

    delta_microcredits BIGINT NOT NULL,
    balance_after_microcredits BIGINT NOT NULL,

    -- Logged but never charged (shadow mode, grandfathered, no billing row).
    shadow BOOLEAN NOT NULL DEFAULT FALSE,
    -- On 'reserve' rows: flipped when the matching settle/release lands.
    settled BOOLEAN NOT NULL DEFAULT FALSE,

    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

    UNIQUE (request_id, entry_type)
);

-- Columns added after the table first shipped, for databases created from an earlier draft.
ALTER TABLE ai_credit_ledger ADD COLUMN IF NOT EXISTS shadow BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE ai_credit_ledger ADD COLUMN IF NOT EXISTS settled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_ai_credit_ledger_company_created
    ON ai_credit_ledger(company_id, created_at DESC);

-- Open reservations, for the stale-reservation reaper.
CREATE INDEX IF NOT EXISTS idx_ai_credit_ledger_open_reservations
    ON ai_credit_ledger(company_id, created_at)
    WHERE entry_type = 'reserve';
