-- ============================================================================
-- Migration 072: Self-serve billing accounts, invoices, webhook events
-- ============================================================================
-- One billing_accounts row per company: which payment provider holds the
-- customer (Stripe today, Polypay later — the provider is per row so both can
-- coexist during a cutover), the plan, subscription status, trial window,
-- paid Metrc writer seats and the AI credit auto-reload settings. Money is
-- integer cents; AI credits are BIGINT microcredits (1 credit = 1,000).
--
-- billing_invoices mirrors provider invoices/charges in a provider-neutral
-- shape for Settings → Billing. payment_webhook_events makes webhook handling
-- idempotent (provider_event_id is the primary key).
--
-- Backfill: every company that exists before this migration is marked
-- billing_mode = 'grandfathered' with an active 'enterprise' plan so existing
-- tenants (Proper etc.) are never paywalled. New companies get their row from
-- utils/billing.ensureBillingAccount on first login.
--
-- Idempotent: safe to re-run.
--
-- Run: node scripts/run-migration.mjs migrations/072_billing_accounts.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS billing_accounts (
    company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,

    billing_mode VARCHAR(24) NOT NULL DEFAULT 'self_serve'
        CHECK (billing_mode IN ('self_serve', 'enterprise_manual', 'grandfathered', 'internal')),
    payment_provider VARCHAR(16) NOT NULL DEFAULT 'stripe'
        CHECK (payment_provider IN ('stripe', 'polypay', 'manual', 'mock')),
    provider_customer_id TEXT,
    provider_subscription_id TEXT,
    provider_payment_method_token TEXT,
    -- { "type": "card" | "ach", "brand", "last4", "expMonth", "expYear" }
    payment_method_summary JSONB,
    -- Stripe subscription item ids today; Polypay vault / MIT flags later.
    provider_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,

    plan_code VARCHAR(40) NOT NULL DEFAULT 'trial'
        CHECK (plan_code IN ('trial', 'workspace_monthly', 'workspace_annual', 'enterprise')),
    subscription_status VARCHAR(24) NOT NULL DEFAULT 'trialing'
        CHECK (subscription_status IN ('trialing', 'active', 'past_due', 'trial_expired', 'canceled', 'unpaid')),

    base_price_cents INTEGER NOT NULL DEFAULT 5000,
    metrc_seat_price_cents INTEGER NOT NULL DEFAULT 2000,
    paid_metrc_seats INTEGER NOT NULL DEFAULT 0 CHECK (paid_metrc_seats >= 0),
    account_credit_cents INTEGER NOT NULL DEFAULT 0,
    -- 1,000 credits included per month.
    included_monthly_microcredits BIGINT NOT NULL DEFAULT 1000000,
    -- Denormalised SUM(remaining) of live ai_credit_grants; reconciled nightly.
    cached_microcredit_balance BIGINT NOT NULL DEFAULT 0,

    trial_ends_at TIMESTAMP WITH TIME ZONE,
    current_period_start TIMESTAMP WITH TIME ZONE,
    current_period_end TIMESTAMP WITH TIME ZONE,
    grace_period_ends_at TIMESTAMP WITH TIME ZONE,
    cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,

    auto_reload_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    auto_reload_threshold_microcredits BIGINT,
    auto_reload_pack_code VARCHAR(40),
    auto_reload_monthly_cap_cents INTEGER,
    auto_reload_spent_period_cents INTEGER NOT NULL DEFAULT 0,
    last_auto_reload_at TIMESTAMP WITH TIME ZONE,

    billing_email TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_accounts_provider_customer
    ON billing_accounts(payment_provider, provider_customer_id);
CREATE INDEX IF NOT EXISTS idx_billing_accounts_provider_subscription
    ON billing_accounts(payment_provider, provider_subscription_id);
CREATE INDEX IF NOT EXISTS idx_billing_accounts_status
    ON billing_accounts(subscription_status);

-- Keep updated_at honest for writers that forget to set it (trigger function from 001).
DROP TRIGGER IF EXISTS update_billing_accounts_updated_at ON billing_accounts;
CREATE TRIGGER update_billing_accounts_updated_at BEFORE UPDATE ON billing_accounts
    FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

CREATE TABLE IF NOT EXISTS billing_invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,

    payment_provider VARCHAR(16) NOT NULL
        CHECK (payment_provider IN ('stripe', 'polypay', 'manual', 'mock')),
    provider_invoice_id TEXT UNIQUE,
    provider_charge_id TEXT,
    invoice_number TEXT,

    kind VARCHAR(24) NOT NULL
        CHECK (kind IN ('subscription', 'seat_proration', 'credit_topup', 'auto_reload')),
    status VARCHAR(16) NOT NULL
        CHECK (status IN ('draft', 'open', 'paid', 'failed', 'void', 'refunded')),

    subtotal_cents INT,
    credit_applied_cents INT DEFAULT 0,
    tax_cents INT DEFAULT 0,
    total_cents INT,
    -- [{ "description", "quantity", "unitCents", "totalCents" }, ...]
    line_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    hosted_invoice_url TEXT,

    attempt_count INT DEFAULT 0,
    next_retry_at TIMESTAMP WITH TIME ZONE,
    failure_reason TEXT,

    period_start TIMESTAMP WITH TIME ZONE,
    period_end TIMESTAMP WITH TIME ZONE,
    paid_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_invoices_company_created
    ON billing_invoices(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
    provider_event_id TEXT PRIMARY KEY,
    payment_provider VARCHAR(16) NOT NULL,
    event_type TEXT NOT NULL,
    company_id UUID,
    status VARCHAR(16) NOT NULL
        CHECK (status IN ('received', 'processed', 'failed', 'ignored')),
    error TEXT,
    received_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    processed_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_pending
    ON payment_webhook_events(status) WHERE status <> 'processed';

-- Backfill: pre-existing tenants are grandfathered and never paywalled.
INSERT INTO billing_accounts (company_id, billing_mode, plan_code, subscription_status, trial_ends_at)
SELECT id, 'grandfathered', 'enterprise', 'active', NULL FROM companies
ON CONFLICT DO NOTHING;
