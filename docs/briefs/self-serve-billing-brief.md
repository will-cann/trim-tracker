# Design Brief: Self-Serve Paid Workspaces, Metrc Writer Seats & AI Credits

**Status:** Phase 1–3 built (shadow mode); Phase 4 enforcement awaits rate calibration; Phase 5 (Polypay) not started. Operations runbook: `docs/billing.md`.
**Last updated:** 2026-12-22
**Related:** `docs/metrc-sync.md`, `docs/manifest-t3.md`, `docs/briefs/t3-metrc-sync-brief.md`, `docs/briefs/role-department-system-brief.md`, `docs/briefs/free-tier-plg-funnels.md`, `docs/llm-plugin.md`

---

## 1. Goal & Commercial Model

Enable cannabis cultivation, post-harvest, and extraction facilities to sign up, trial, subscribe, expand Metrc seats, and buy AI credits completely self-serve—starting on **Stripe** for speed to launch while isolating all provider calls behind an adapter so the platform can migrate cleanly to **Polypay** without rewriting billing, entitlements, or credit logic.

### Three-Lever Pricing Structure

| Lever | Price | Included / Entitlement | COGS & Margin Guardrail |
|---|---|---|---|
| **14-Day Free Trial** | **$0** (no credit card required) | Full operational workspace, unlimited non-Metrc users, **500 starter AI credits (~$5 retail value)** expiring on Day 14. Read-only Metrc preview via sample data or BYO T3 secret key (no NeuroCann-funded T3+ seat until a payment method is on file). | Caps trial COGS to ~$1.50 max; prevents free signups from draining NeuroCann's T3+ org seat pool. |
| **Base Workspace** | **$50 / month** *(optional $500 / year)* | Full facility platform (Plant Map, Harvests, Trim Sessions, Extraction, Packages, Supplies, Ordering, SOPs, Tasks, Reports, MCP `/mcp` facility tools), **unlimited free floor/task-completing users** (trimmers, cultivation staff, lab/harvest techs = **$0/seat**), and **1,000 included AI credits/month (~$10 retail value)** resetting each billing cycle (no rollover). | At ~3× credit markup, 1,000 credits ≈ $3.30 raw Anthropic/Deepgram COGS → **~93% gross margin** on the $50 base. |
| **Metrc-Mutating User Add-On** | **$20 / month** *(configurable $15–$25)* | Per named user authorized to perform **Metrc mutations** through NeuroCann, backed by **their own Metrc employee login / T3+ seat** for state-compliant audit attribution. Prorated automatically when added or removed mid-cycle. | 1:1 alignment with T3+ per-seat COGS + recurring margin. |
| **AI Credit Top-Ups** | Prepaid packs *(e.g., $25 = 2,500 cr, $100 = 10,500 cr, $250 = 27,500 cr)* + opt-in Auto-Reload | Purchased credits **roll over** (12-month expiry) and burn **after** monthly included credits. Core operational CRUD never stops when credits reach `0`. | ~65–70% gross margin across Haiku, Sonnet, Opus, and Deepgram STT. |

### Read-Only Metrc Sync Edge Case (0 Mutating Users)
Running `cron-metrc-sync` every 15 minutes requires at least one active T3+ key to pull data from Metrc:
- **Standard paid case (`paid_metrc_seats >= 1`):** Having at least one paid Metrc-mutating user covers the facility's background 15-minute Metrc → NeuroCann mirror. All other team members read the synced Postgres mirror for **$0/user** subject to their NeuroCann permissions.
- **Read-only Metrc workspace (`paid_metrc_seats = 0`):** Requires either **1 Metrc Sync Connection seat** (at the same $15–$25/mo rate, covering NeuroCann's T3+ seat COGS) **or** a **BYO T3+ secret key** pasted in Settings → Metrc (already supported by `metrc-connection.ts`; $0 T3 COGS for NeuroCann).

---

## 2. Metrc Seat Semantics & Permission Fine-Tuning

Charging strictly per **Metrc-mutating user** aligns product adoption (floor teams join free) with state compliance reality (Metrc audits every write under the specific Metrc employee login that submitted it).

### A. Read Mirror vs. Mutation Boundary

| Operation Tier | Examples (Current & Phase 3 Roadmap) | Paid Metrc Seat Required? | Credentials Used |
|---|---|---|---|
| **Synced Mirror Reads** | Reading synced `plants`, `plant_batches`, `harvests`, `packages`, `rooms`, `strains`, Plant Map, Reports | **No (Free)** — governed by role, department & license scope | None (reads Neon Postgres) |
| **NeuroCann-Only Floor Operations** | Completing `human_tasks`, trim weights, Harvest Day plant weights, bud-rot health events, room layout moves, `/manifest` barcode scanning & dry-run verification (`t3-verify-packages`, `submit=false`) | **No (Free)** — governed by role & department | Facility read-only T3 key (for live `/manifest` tag verification) |
| **Metrc Mutations** | `t3-create-transfer` (`submit=true`); Phase 3: package create/adjust/hold/finish, harvest create/waste/finish, plant phase moves/tagging/destruction, transfer receive | **Yes ($15–$25/mo per user)** | **Caller's own per-user Metrc login / T3 key** (`metrc_connections.scope = 'user'`) |

### B. Delegated "Floor Tech → Compliance Approver" Pattern
Builds directly on `human_tasks.onCompleteAction`:
1. A free floor user completes physical work in NeuroCann (e.g., weighs a harvest batch or scans 16 cases for a manifest).
2. NeuroCann persists the operational record and queues any required Metrc mutation for a paid **Metrc Writer** (Compliance Admin, Lead Packager, or Director).
3. The Metrc Writer reviews and submits to Metrc under their own Metrc login—keeping floor adoption frictionless while enforcing 1:1 per-writer compliance attribution and billing.

### C. Current RBAC Gaps to Fix (Codebase Audit)
Auditing `authorize(` across `netlify/functions/` surfaced five concrete issues to address alongside billing:

1. **Read endpoints lack department scoping:** `get-packages.ts`, `get-plant-map.ts`, `get-harvests.ts`, `get-rooms.ts`, `get-extraction-logs.ts`, and `get-manifest-analytics.ts` only call `resolveContext()` (company scoping) without checking `requiredDept`. A `trim` technician can currently read vault packages and plant maps directly.
2. **No per-license scoping for non-directors:** Multi-license facilities (`CUL*` vs. `MAN*` vs. retail) need optional `license_scope TEXT[]` on `users` and `trimmer_profiles` (`NULL` = all company licenses for admins/directors/compliance; explicit list for scoped managers/techs).
3. **Wholesale financial fields exposed alongside operational rows:** Wholesale unit prices, order totals, and vendor costs (in `manifest_sessions`, `packages`, `ordering`) should be stripped/redacted unless `can_view_financials = true` (default `true` for `admin`/`director` and `department_manager` in `procurement`/`compliance`; `false` for `technician`).
4. **Hardcoded `director`-only transfer submit gate:** `netlify/functions/t3-create-transfer.ts:31` hardcodes `SUBMIT_ROLE = 'director'`, blocking a `department_manager` in `compliance` or a Lead Packager with a paid Metrc Writer seat. Replace with `authorizeMetrcMutation(ctx, action)` checking:
   - active workspace subscription,
   - `users.metrc_write_seat = true`,
   - active personal `metrc_connections` row (`scope = 'user'`) with T3 permission for that action on the target license,
   - NeuroCann department authorization for that operational domain.
5. **Stale role string bug:** `netlify/functions/upsert-metrc-item.ts:18` still calls `authorize(context, 'lead')` (`'lead'` was removed in migration `041`, so `ROLE_LEVEL['lead']` is `undefined`). Update to `'department_manager'`.

### D. Target Synced-Data Permission Matrix (Free Users)

| Role | Departments | Synced Metrc Entities Visible | Wholesale / Financial Fields | Metrc Mutations |
|---|---|---|---|---|
| `admin` / `director` | All (`[]`) | All synced tables & licenses | Visible | Only if assigned a paid **Metrc Writer Seat** |
| `department_manager` | `cultivation` | `plants`, `plant_batches`, `harvests`, `rooms`, `strains` (within `license_scope`) | Redacted (unless opted in) | Only if assigned a paid **Metrc Writer Seat** |
| `department_manager` | `post_harvest`, `trim` | `harvests`, flower/trim/FF `packages` (within `license_scope`) | Redacted | Only if assigned a paid **Metrc Writer Seat** |
| `department_manager` | `extraction`, `lab` | `packages` (biomass/concentrates/lab states), `metrc_items` | Optional | Only if assigned a paid **Metrc Writer Seat** |
| `department_manager` | `compliance` | All synced tables, `metrc_sync_status`, `/manifest` read/verify | Visible | Only if assigned a paid **Metrc Writer Seat** |
| `technician` | Assigned dept(s) | Scoped operational view only (own tasks, assigned room plants, Harvest Day, `/manifest` case scanning) | **Redacted** | **Never** (queues approval for a Metrc Writer) |

---

## 3. Complete AI Workflow Credit Inventory

Every Anthropic and Deepgram endpoint in `netlify/functions/` is wrapped by `withAiCredits()` in `netlify/functions/utils/aiCredits.ts`:

| Workflow Key | Function(s) | Model / Service | Metering & Special Handling |
|---|---|---|---|
| `ai_chat` | `ai-parse.ts` | `claude-haiku-4-5-20251001` / `claude-sonnet-5-5` (multi-turn SSE) | Reserve upfront ceiling; sum `usage` (`input`, `output`, `cache_creation`, `cache_read` — already parsed at `ai-parse.ts:3254`) across all loop turns; settle exact delta in `finally` even on mid-stream disconnect. |
| `pick_list_parse` | `parse-pick-list.ts` (`utils/documentParse.ts`) | `claude-sonnet-5-5` (vision PDF/image, up to 16k output tokens) | Update `askClaudeAboutDocument` to return `payload.usage`; reserve higher ceiling for multi-page PDFs. |
| `invoice_parse` | `parse-invoice.ts` (`utils/documentParse.ts`) | `claude-sonnet-5-5` (vision PDF/image, up to 8k output tokens) | Uses updated `askClaudeAboutDocument` usage return. |
| `room_schematic` | `parse-room-schematic.ts` | `SCHEMATIC_PARSE_MODEL` (default `claude-opus-5-5`) | Opus rate multiplier (~5× Sonnet). |
| `product_match` | `match-products-ai.ts` | `claude-opus-5-5` | Opus rate multiplier. |
| `report_generate` | `generate-report.ts` | `claude-sonnet-5-5` | Standard reserve + settle. |
| `vendor_menu_parse` | `parse-vendor-menu.ts` | `claude-sonnet-5-5` | Standard reserve + settle. |
| `inbound_menu_parse` | `receive-email.ts` → `parse-inbound-menu.ts` (`utils/menuExtraction.ts`) | `claude-haiku-4-5-20251001` | **Async webhook (no user session):** never fail `receive-email` on 0 credits; mark `contact_messages.parsed_as = 'skipped_no_credits'` and expose a "Parse now" button after top-up. |
| `voice_stt` | `deepgram-token.ts` → `useDeepgram.ts` | Deepgram streaming STT | Replace raw `DEEPGRAM_API_KEY` return (`deepgram-token.ts:38`) with short-lived scoped Deepgram temporary keys and meter per session minute. |

**Excluded from AI credits:**
- **MCP server (`netlify/functions/mcp.ts`):** Does not call Anthropic (the caller's own ChatGPT/Claude pays LLM tokens). Gate facility tools on **active workspace subscription**, not AI credits.
- **Public free tools:** `mcpPublicTools.ts`, `/demo`, `/pricing`.

### Credit Unit & Concurrency Mechanics
- **Internal precision:** Store all amounts as `BIGINT` **microcredits** (`1 credit = 1,000 microcredits`; display `1 credit = $0.01` retail value) so fractional Haiku cache-hit turns don't suffer rounding drift.
- **Formula (`shared/billing/plans.ts`):**
  `microcredits = Math.max(MIN_CALL_MICROCREDITS, Math.ceil(rawProviderCostUsd * TARGET_MARKUP * 100_000))`
  with discounted pricing for `cache_read_input_tokens`.
- **Atomic Reserve → Execute → Settle:** Run reserve and settle inside pooled Postgres transactions locking the company row (`SELECT ... FROM billing_accounts WHERE company_id = $1 FOR UPDATE`) so concurrent chats or multi-PDF uploads never race below zero.
- **FIFO Bucket Burn:** Consume `ai_credit_grants` ordered by `expires_at ASC NULLS LAST, created_at ASC` (trial credits → expiring monthly allowance → rollover purchased top-ups).
- **Stale Reservation Reaper:** Release open reservations older than 10 minutes (from killed Lambdas) in `cron-compute-metrics.ts`.
- **Shadow Mode Rollout:** Ship Phase 1 with `BILLING_SHADOW_MODE=true` for 1–2 weeks to log real production credit burn before flipping enforcement on.

---

## 4. 14-Day Cardless Free Trial Onboarding

1. **Public Entry (`/pricing`):** Interactive calculator (`$50` base + Metrc Writer seats stepper + "Floor/task users: Free" callout + AI credit examples) → **"Start 14-Day Free Trial (No Card Needed)"** saves chosen options in `sessionStorage` and calls Auth0 `loginWithRedirect({ authorizationParams: { screen_hint: 'signup' } })`.
2. **Auto-Provisioning (`netlify/functions/utils/auth.ts`):** On first login for a new company, insert `billing_accounts` (`subscription_status = 'trialing'`, `trial_ends_at = NOW() + INTERVAL '14 days'`, `paid_metrc_seats = 0`) and grant **500 starter AI credits** (`source_type = 'trial'`, `expires_at = trial_ends_at`).
3. **Anti-Abuse Guardrails:**
   - Require `email_verified === true` on the Auth0 token before unlocking trial AI credits.
   - Block disposable email domains from trial credit grants; alert/throttle >3 new trial companies from the same IP/domain in 24h.
   - Block `t3RegisterMetrcLogin` until `subscription_status = 'active' && paid_metrc_seats >= 1` so free trials never consume NeuroCann's T3+ org seats.
4. **Guided Day-0 Checklist (`OnboardingWizard.tsx`):**
   - Name facility & select active modules.
   - Fast first value: import room schematic (consumes trial AI credits), upload room sheet, or add licenses/strains.
   - Invite floor/task team members ("Always free — $0/seat").
   - Optional Metrc preview (sample order in `/manifest` or BYO T3 key; 1-click Metrc login prompts adding a payment method + Metrc Writer seat).
5. **Conversion & Expiry:**
   - Persistent non-blocking trial bar (`11 days left · 380/500 AI credits · [Activate Workspace]`).
   - SendGrid reminders on Days 7, 12, and 14.
   - On Day 14 without a payment method → `trial_expired`: **read-only + export mode** (all operational data preserved; adding a payment method immediately restores write access).

---

## 5. Processor-Agnostic Architecture: Stripe First → Polypay Migration

Only `netlify/functions/utils/payments/` ever imports `stripe` (and later Polypay). Every database table, webhook handler, entitlement check, and frontend screen uses provider-neutral abstractions.

### `BillingProvider` Interface (`netlify/functions/utils/payments/provider.ts`)
```ts
export type PaymentProviderId = 'stripe' | 'polypay' | 'manual';

export interface BillingProvider {
  readonly id: PaymentProviderId;
  createSubscriptionCheckout(opts: SubscriptionCheckoutOpts): Promise<{ checkoutUrl: string; providerCustomerId: string }>;
  createBillingPortalSession(opts: { providerCustomerId: string; returnUrl: string }): Promise<{ portalUrl: string }>;
  previewMetrcSeatChange(opts: SeatChangeOpts): Promise<ProrationPreview>;
  updateMetrcSeatQuantity(opts: SeatChangeOpts): Promise<{ invoiceId?: string; paidImmediately: boolean }>;
  createCreditTopUpCheckout(opts: TopUpCheckoutOpts): Promise<{ checkoutUrl: string }>;
  chargeAutoReload(opts: AutoReloadChargeOpts): Promise<{ status: 'succeeded' | 'pending' | 'failed'; providerChargeId: string; failureReason?: string }>;
  parseWebhook(rawBody: Buffer, headers: Record<string, string | undefined>): NormalizedBillingEvent | null;
}
```

### Phase A: Running on Stripe (Day 1)
- **Stripe Catalog (Test + Live):**
  - `NeuroCann Operations Workspace` — `$50/mo` (and optional `$500/yr`).
  - `Compliance Sync Writer Seat` — `$20/mo` (adjustable quantity `0..100`, prorated via `subscriptionItems.update` + `invoices.retrieveUpcoming`).
  - One-time `AI Workflow Credit Pack` prices (`$25` / `$100` / `$250`).
- **B2B SaaS Stripe Hygiene:** Keep product names, checkout copy, and statement descriptors (`NEUROCANN SOFTWARE`) strictly B2B operations/compliance software (never plant-touching commerce). Enable `automatic_tax: { enabled: true }` and Stripe Smart Retries.
- **Grandfathering Existing Tenants:** Existing design partners (e.g., Proper on `proper-neurocann` / `MANIFEST_COMPANY_IDS`) are backfilled with `billing_mode = 'grandfathered'` (or `'enterprise_manual'`) so self-serve paywalls never interrupt them.

### Phase B: Migrating to Polypay (Zero-Downtime Cutover)
Because `payment_provider` is stored **per company row** (`billing_accounts.payment_provider`), Stripe and Polypay can coexist cleanly during cutover:
1. **Before building `utils/payments/polypay.ts`, confirm 5 specs with Polypay engineering:**
   - Hosted card fields vs. hosted vault URL (keep NeuroCann PCI SAQ-A).
   - Vault token support for **Merchant-Initiated Transactions (MIT)** (variable monthly renewals + off-session auto-reload).
   - ACH bank vaulting & async settlement/return webhook events.
   - Idempotency header & webhook signature algorithm.
   - Sandbox credentials, test cards, and B2B SaaS statement descriptor.
2. **Add `PolypayProvider` + `cron-billing-cycle.ts`:** NeuroCann's daily scheduler generates itemized `billing_invoices` (`$50 Base + N × $20 Metrc Seats − prorated account_credit_cents`), charges vaulted Polypay tokens with `idempotencyKey = invoice.id`, runs Day 1/3/5 dunning retries, and grants monthly AI credits on settlement.
3. **Cut over in two waves:**
   - **Wave 1 (New signups):** Set `DEFAULT_PAYMENT_PROVIDER=polypay` so all new self-serve conversions vault on Polypay immediately.
   - **Wave 2 (Existing Stripe workspaces):** Either execute a PCI-L1 Stripe → Polypay PAN token migration and set `cancel_at_period_end = true` on Stripe, or show a one-time "Update payment method" banner that vaults on Polypay and cancels the Stripe subscription at period end. AI credit balances, ledger history, Metrc Writer seats, and T3 connections remain untouched throughout.

---

## 6. Database Schema (Migrations `072`–`074`)

### `migrations/072_billing_accounts.sql`
- **`billing_accounts`** (`company_id UUID PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE`)
  - `billing_mode VARCHAR(24) NOT NULL DEFAULT 'self_serve'` (`self_serve | enterprise_manual | grandfathered | internal`)
  - `payment_provider VARCHAR(16) NOT NULL DEFAULT 'stripe'` (`stripe | polypay | manual`)
  - `provider_customer_id TEXT`, `provider_subscription_id TEXT`, `provider_payment_method_token TEXT`
  - `payment_method_summary JSONB` *(e.g. `{ type: 'card'|'ach', brand, last4, expMonth, expYear }`)*
  - `provider_metadata JSONB NOT NULL DEFAULT '{}'::jsonb` *(Stripe item IDs today; Polypay vault/MIT flags later)*
  - `plan_code VARCHAR(40) NOT NULL DEFAULT 'trial'` (`trial | workspace_monthly | workspace_annual | enterprise`)
  - `subscription_status VARCHAR(24) NOT NULL DEFAULT 'trialing'` (`trialing | active | past_due | trial_expired | canceled | unpaid`)
  - `base_price_cents INTEGER NOT NULL DEFAULT 5000`
  - `metrc_seat_price_cents INTEGER NOT NULL DEFAULT 2000`
  - `paid_metrc_seats INTEGER NOT NULL DEFAULT 0 CHECK (paid_metrc_seats >= 0)`
  - `account_credit_cents INTEGER NOT NULL DEFAULT 0`
  - `included_monthly_microcredits BIGINT NOT NULL DEFAULT 1000000` *(1,000 credits)*
  - `cached_microcredit_balance BIGINT NOT NULL DEFAULT 0`
  - `trial_ends_at`, `current_period_start`, `current_period_end`, `grace_period_ends_at`, `cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE`
  - `auto_reload_enabled BOOLEAN NOT NULL DEFAULT FALSE`, `auto_reload_threshold_microcredits BIGINT`, `auto_reload_pack_code VARCHAR(40)`, `auto_reload_monthly_cap_cents INTEGER`, `auto_reload_spent_period_cents INTEGER NOT NULL DEFAULT 0`, `last_auto_reload_at TIMESTAMPTZ`
  - `billing_email TEXT`, `created_at TIMESTAMPTZ DEFAULT NOW()`, `updated_at TIMESTAMPTZ DEFAULT NOW()`
- **`billing_invoices`**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE`
  - `payment_provider VARCHAR(16) NOT NULL`, `provider_invoice_id TEXT UNIQUE`, `provider_charge_id TEXT`
  - `invoice_number TEXT`, `kind VARCHAR(24) NOT NULL` (`subscription | seat_proration | credit_topup | auto_reload`)
  - `status VARCHAR(16) NOT NULL` (`draft | open | paid | failed | void | refunded`)
  - `subtotal_cents INT`, `credit_applied_cents INT DEFAULT 0`, `tax_cents INT DEFAULT 0`, `total_cents INT`
  - `line_items JSONB NOT NULL DEFAULT '[]'::jsonb`, `hosted_invoice_url TEXT`
  - `attempt_count INT DEFAULT 0`, `next_retry_at TIMESTAMPTZ`, `failure_reason TEXT`
  - `period_start TIMESTAMPTZ`, `period_end TIMESTAMPTZ`, `paid_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ DEFAULT NOW()`
- **`payment_webhook_events`**
  - `provider_event_id TEXT PRIMARY KEY`, `payment_provider VARCHAR(16) NOT NULL`, `event_type TEXT NOT NULL`, `company_id UUID`, `status VARCHAR(16) NOT NULL`, `error TEXT`, `received_at TIMESTAMPTZ DEFAULT NOW()`, `processed_at TIMESTAMPTZ`

### `migrations/073_ai_credit_ledger.sql`
- **`ai_credit_grants`**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE`
  - `source_type VARCHAR(24) NOT NULL` (`trial | plan_monthly | topup_pack | auto_reload | admin_adjustment`)
  - `idempotency_key TEXT UNIQUE` *(e.g. `trial:<companyId>`, `inv:<providerInvoiceId>`, `pi:<providerChargeId>`)*
  - `invoice_id UUID REFERENCES billing_invoices(id) ON DELETE SET NULL`
  - `initial_microcredits BIGINT NOT NULL`, `remaining_microcredits BIGINT NOT NULL CHECK (remaining_microcredits >= 0)`
  - `expires_at TIMESTAMPTZ`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - Index: `(company_id, expires_at NULLS LAST, created_at) WHERE remaining_microcredits > 0`
- **`ai_credit_ledger`**
  - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`, `company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE`, `user_id UUID REFERENCES users(id) ON DELETE SET NULL`
  - `request_id UUID NOT NULL`, `entry_type VARCHAR(16) NOT NULL` (`grant | reserve | settle | release | expire | refund`)
  - `workflow VARCHAR(40)`, `model VARCHAR(64)`
  - `input_tokens INT`, `output_tokens INT`, `cache_read_tokens INT`, `cache_write_tokens INT`
  - `delta_microcredits BIGINT NOT NULL`, `balance_after_microcredits BIGINT NOT NULL`
  - `metadata JSONB NOT NULL DEFAULT '{}'::jsonb`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `UNIQUE (request_id, entry_type)`
  - Index: `(company_id, created_at DESC)` and partial index for open reservations (`WHERE entry_type = 'reserve'`).

### `migrations/074_metrc_writer_seats_and_permissions.sql`
- `users`: add `metrc_write_seat BOOLEAN NOT NULL DEFAULT FALSE`, `metrc_seat_granted_at TIMESTAMPTZ`, `metrc_seat_granted_by UUID REFERENCES users(id) ON DELETE SET NULL`, `license_scope TEXT[]`, `can_view_financials BOOLEAN NOT NULL DEFAULT FALSE` (backfill `can_view_financials = TRUE` for existing `admin`/`director`).
- `trimmer_profiles`: add `metrc_write_seat_requested BOOLEAN NOT NULL DEFAULT FALSE`, `license_scope TEXT[]`, `can_view_financials BOOLEAN NOT NULL DEFAULT FALSE`.
- `metrc_connections`: add `scope VARCHAR(16) NOT NULL DEFAULT 'company' CHECK (scope IN ('company', 'user'))`, `user_id UUID REFERENCES users(id) ON DELETE CASCADE`, `t3_seat_registered BOOLEAN NOT NULL DEFAULT FALSE`; drop `UNIQUE (company_id)` and replace with:
  - `CREATE UNIQUE INDEX idx_metrc_conn_company ON metrc_connections(company_id) WHERE scope = 'company'`
  - `CREATE UNIQUE INDEX idx_metrc_conn_user ON metrc_connections(company_id, user_id) WHERE scope = 'user'`

---

## 7. Backend & Frontend Surface Map

### Shared Types (`shared/billing/`)
- `shared/billing/plans.ts` — Plan catalog (`$50` base, `$20` Metrc writer seat), credit packs, model token-to-microcredit rate table, formatting helpers.
- `shared/billing/types.ts` — Wire DTOs (`BillingStatus`, `CreditUsageBreakdown`, `MetrcSeatSummary`, `ProrationPreview`, structured `402` error codes).

### Backend (`netlify/functions/`)
- **Utilities:**
  - `utils/payments/provider.ts`, `utils/payments/stripe.ts`, `utils/payments/mock.ts` *(and later `utils/payments/polypay.ts`)*
  - `utils/billing.ts` — `ensureBillingAccount`, `assertWorkspaceActive`, `authorizeMetrcMutation`, `isMetrcSyncBillable`, `applyBillingEvent`
  - `utils/aiCredits.ts` — `reserveCredits`, `settleCredits`, `releaseReservation`, `grantCredits`, `withAiCredits`, `reapStaleReservations`
- **New Functions:**
  - `billing-status.ts` (`GET`, any signed-in user)
  - `billing-checkout.ts` (`POST`, `director`+) — Base subscription + initial Metrc seats, or credit pack top-up
  - `billing-portal.ts` (`POST`, `director`+) — Opens Stripe Billing Portal (later Polypay card/invoice modal)
  - `billing-metrc-seats.ts` (`POST` / `PATCH`, `director`+) — Proration preview + toggle `users.metrc_write_seat` + provider quantity update
  - `billing-credits.ts` (`GET` usage/ledger, `PATCH` auto-reload config, `director`+)
  - `billing-invoices.ts` (`GET`, `director`+) — Normalized invoice list
  - `stripe-webhook.ts` (`POST`, Stripe signature verified) — Normalizes Stripe events into `applyBillingEvent`
- **Existing Function Updates:**
  - `auth.ts` — Provision `billing_accounts` + 500 trial credits on new company signup; propagate `metrc_write_seat_requested`, `license_scope`, `can_view_financials` on invite acceptance.
  - `sync-user.ts` — Return `billingSummary` (`status`, `trialEndsAt`, `metrcWriteSeat`, `creditBalance`) on login bootstrap.
  - `metrc-connection.ts` — Support `scope = 'company' | 'user'`; gate `t3RegisterMetrcLogin` on active subscription + available Metrc seat.
  - `t3-create-transfer.ts`, `metrc-sync-start.ts`, `cron-metrc-sync.ts`, `utils/manifestAuth.ts` — Enforce `authorizeMetrcMutation` / `isMetrcSyncBillable`.
  - `get-packages.ts`, `get-plant-map.ts`, `get-harvests.ts`, `get-extraction-logs.ts`, `get-manifest-analytics.ts`, `upsert-metrc-item.ts` — Enforce department/license read scoping, redact financials when `!can_view_financials`, fix stale `'lead'` role.
  - `utils/documentParse.ts` & `utils/menuExtraction.ts` — Return Anthropic `usage` tokens alongside parsed output.
  - All 9 AI endpoints — Wrap with `withAiCredits()`.
  - `cron-compute-metrics.ts` — Reap stale reservations, expire lapsed credit grants, reconcile `cached_microcredit_balance = SUM(delta_microcredits)`, record T3+ org seat headroom metric.

### Frontend (`src/`)
- `src/components/public/PricingPage.tsx` (at `/pricing` in `publicRouter.ts` & `PublicSite.tsx`)
- `src/contexts/BillingContext.tsx` + `402` response handling in `src/services/apiService.ts`
- `src/components/settings/BillingSection.tsx` (added to `SettingsNav.tsx` as `'billing'`)
- `src/components/OnboardingWizard.tsx` + persistent trial/grace banner in `src/App.tsx`
- `src/components/TeamDashboard.tsx` — **Metrc Writer ($20/mo)** toggle with proration preview, **License Scope** picker, **Financials** toggle, and clear **"Floor / task users: Free"** badge
- `src/components/settings/MetrcConnectionSection.tsx` & `src/manifest/components/ConnectMetrcGate.tsx` — Company Read Sync vs. Personal Metrc Writer Login UI
- `src/components/AIHome.tsx` & `src/components/ChatPanel.tsx` — Low-credit indicator (<20%) and inline top-up card on `402`

---

## 8. Phased Implementation Plan

| Phase | Scope | Exit Criteria |
|---|---|---|
| **Phase 1: Schema, Permissions & Shadow Metering** | Ship migrations `072`–`074` (backfilling existing tenants like Proper as `grandfathered`); enforce department/license/financial read scoping on `get-*` endpoints and fix `upsert-metrc-item.ts`; implement `shared/billing/` and `utils/aiCredits.ts`; wrap all 9 AI workflows in **shadow mode** (`BILLING_SHADOW_MODE=true`). | All existing tests + new unit tests pass; production shadow logs capture real per-workflow token/credit burn with zero user impact. |
| **Phase 2: 14-Day Cardless Trial & Stripe Base Subscriptions** | Provision 14-day trials with 500 credits on verified Auth0 signup; implement `StripeProvider`, `stripe-webhook.ts`, `billing-checkout.ts`, `billing-portal.ts`, `billing-status.ts`, `billing-invoices.ts`; ship `/pricing`, `OnboardingWizard`, Trial bar, and Settings → Billing. | End-to-end self-serve signup → 14-day trial → Stripe Checkout (`$50/mo`) → webhook activation → monthly credit grant verified via Stripe CLI + test clocks. |
| **Phase 3: Per-Metrc-Mutating-User Seats** | Ship `billing-metrc-seats.ts`, per-user `metrc_connections` (`scope = 'user'`), `authorizeMetrcMutation()` in `t3-create-transfer.ts`, Team UI toggles with proration preview, T3+ org seat headroom alerts. | Adding/removing Metrc Writers prorates cleanly in Stripe; free floor users read permissioned synced data without paying per-seat; Proper/grandfathered deploys unaffected. |
| **Phase 4: Live AI Credit Enforcement & Top-Ups** | Calibrate credit rates from Phase 1 shadow logs; flip `BILLING_SHADOW_MODE=false`; launch Stripe top-up packs, opt-in Auto-Reload with monthly cap, Deepgram temporary scoped keys, `402` UI modals, and graceful inbound-email `skipped_no_credits` retry. | Zero negative balances under parallel load tests; smooth self-serve recovery at 0 credits; core CRUD stays online at 0 credits. |
| **Phase 5: Polypay Migration (When Ready)** | Implement `PolypayProvider` + `cron-billing-cycle.ts` behind `BillingProvider`; switch `DEFAULT_PAYMENT_PROVIDER=polypay` for new signups; migrate existing Stripe accounts in waves via PAN export or self-serve re-vault. | New and migrated workspaces renew, prorate, and top up through Polypay with zero billing schema or UI rewrites. |

---

## 9. Local Dev & Testing Conventions

- `DEV_BYPASS_AUTH=true` skips billing paywalls by default so local workflows stay frictionless; set `DEV_ENFORCE_BILLING=true` to test trial expiry, seat gates, and `402` credit modals locally.
- Stripe webhooks tested locally with `stripe listen --forward-to localhost:8888/.netlify/functions/stripe-webhook`.
- Vitest coverage required for: token→microcredit rounding & cache discounts, FIFO grant consumption, concurrent `FOR UPDATE` reservation safety, stale reservation reaping, webhook idempotency & out-of-order events, seat proration math, `authorizeMetrcMutation`, department/license read scoping, and grandfathered company bypass.
