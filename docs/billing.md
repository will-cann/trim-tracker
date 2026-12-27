# Self-serve billing — operations

How the Stripe-first workspace subscription, Metrc Writer seats and AI credits run in
production, and how to take them from shadow mode to enforcement. Design rationale lives in
`docs/briefs/self-serve-billing-brief.md`; the code map is in `CLAUDE.md` → "Billing & AI credits".

## What ships, and what it does today

| Piece | Where | Shadow mode (default) | Enforced (`BILLING_SHADOW_MODE=false`) |
|---|---|---|---|
| Trial provisioning | `utils/auth.ts` → `utils/billing.ensureBillingAccount`; `billing-status` runs the same `provisionTrialForNewCompany` when it finds no row (the browser's first requests race sign-in provisioning) and answers 503 `provisioning: true` if that fails too, which `BillingContext` retries twice | New companies get a `trialing` row with 500 starter credits (withheld only for disposable email domains); a missing row is never shown as an enterprise plan | same |
| Included credits top-up | `utils/billing.ensureIncludedCredits` (provisioning, daily pass, every `billing-status` read) | trials missing their starter grant get it; grandfathered / enterprise / internal rows get `ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS` (5,000) per UTC month, expiring at month end | same |
| Workspace gate | `utils/billing.assertWorkspaceActive` (MCP facility tools, Metrc gates) | logs `would refuse` | `trial_expired` / `unpaid` / `canceled` / `past_due` past grace → 402 `TRIAL_EXPIRED` / `SUBSCRIPTION_INACTIVE` |
| AI credits | `utils/aiCredits.withAiCredits` around all 9 AI workflows | reserve + settle rows written with `shadow=true`; settles burn grants FIFO so the shown balance tracks usage, but reservations hold nothing and a zero balance only records a shortfall | grants consumed FIFO; `INSUFFICIENT_CREDITS` 402 at zero |
| Metrc writes | `utils/metrcAuthz.authorizeMetrcMutation` (`t3-create-transfer`) | seat / personal-connection checks log only; role + T3 checks still apply | 402 `METRC_SEAT_REQUIRED` / `METRC_CONNECTION_REQUIRED` |
| Metrc sync | `isMetrcSyncBillable` in `cron-metrc-sync` / `metrc-sync-start` | always billable (`shadow`) | skipped / 402 `METRC_SYNC_UNBILLABLE` without a seat, BYO key or deploy key |
| T3 login registration | `canRegisterMetrcLogin` in `metrc-connection` | allowed | needs an active subscription with ≥ 1 seat |
| Checkout, portal, invoices, packs, seats | `billing-*` handlers + `stripe-webhook` | live (not gated by shadow mode) | live |
| Daily pass | `cron-billing-daily` (06:15 UTC) | live: expires trials (status only), sends reminders, auto-reloads, annual grants, included-credit top-ups | live |

Core operational CRUD (trim sessions, harvests, plants, tasks …) is never gated by credits, and
every company that existed before migration 072 is `billing_mode='grandfathered'` and never refused.

## Environment variables

Set in Netlify (site settings → environment). Local values go in `.env` (see `.env.example`).

| Var | Required for | Notes |
|---|---|---|
| `BILLING_SHADOW_MODE` | — | Unset/`true` = shadow. **Leave unset in prod until the calibration below is done.** |
| `DEV_ENFORCE_BILLING` | local only | With `DEV_BYPASS_AUTH=true`, `true` turns enforcement on locally. |
| `BILLING_PROVIDER` | — | `stripe` \| `mock`. Unset = Stripe when `STRIPE_SECRET_KEY` is set, else mock. Prod should never fall back to mock: set `STRIPE_SECRET_KEY`. |
| `DEFAULT_PAYMENT_PROVIDER` | — | Provider stamped on new rows (Polypay cutover wave 1). Unset = `BILLING_PROVIDER`. |
| `STRIPE_SECRET_KEY` | checkout / portal / seats | `sk_test_…` on previews and locally, `sk_live_…` only on production. |
| `STRIPE_WEBHOOK_SECRET` | webhook | Signing secret of the endpoint below (`whsec_…`). |
| `STRIPE_PRICE_WORKSPACE_MONTHLY` / `STRIPE_PRICE_WORKSPACE_ANNUAL` | subscription checkout | Recurring prices. |
| `STRIPE_PRICE_METRC_SEAT_MONTHLY` | seats | Recurring, quantity 0..100. |
| `STRIPE_PRICE_PACK_25` / `_100` / `_250` | top-ups | One-time prices. |
| `STRIPE_PORTAL_CONFIGURATION` | optional | Billing-portal configuration id. |
| `BILLING_MOCK_SECRET` | mock provider | Signs mock webhooks (`x-mock-signature`). Dev/test only. |
| `APP_BASE_URL` | optional | Checkout / portal return base when Netlify's `URL` / `DEPLOY_PRIME_URL` are wrong. |
| `BILLING_DISPOSABLE_DOMAINS` | optional | Extra comma-separated mailbox domains that get a trial but no starter credits. |
| `DEEPGRAM_PROJECT_ID` | voice | Enables 10-minute temporary Deepgram keys; unset = raw key as before. |
| `RBAC_STRICT_READS` | optional | `true` closes the legacy "no departments = full read" rule. |

Email for trial reminders uses the existing `SENDGRID_API_KEY` / `SENDGRID_FROM_EMAIL` /
`SENDGRID_FROM_NAME` (`stub` logs instead of sending).

## Stripe catalog (manual, test mode then live)

Products and prices — keep the copy strictly B2B operations software, never plant-touching commerce:

1. **NeuroCann Operations Workspace** — `$50.00 / month` recurring → `STRIPE_PRICE_WORKSPACE_MONTHLY`;
   `$500.00 / year` recurring → `STRIPE_PRICE_WORKSPACE_ANNUAL`.
2. **Compliance Sync Writer Seat** — `$20.00 / month` recurring → `STRIPE_PRICE_METRC_SEAT_MONTHLY`.
   (Quantity is managed by `billing-metrc-seats`; the checkout adds the item only when seats > 0.)
3. **AI Workflow Credit Pack** — three one-time prices: `$25.00` → `STRIPE_PRICE_PACK_25`,
   `$100.00` → `STRIPE_PRICE_PACK_100`, `$250.00` → `STRIPE_PRICE_PACK_250`.
4. Settings: statement descriptor `NEUROCANN SOFTWARE`; **automatic tax** on (checkout sessions send
   `automatic_tax.enabled`); **Smart Retries** on; customer portal enabled (optionally save its
   configuration id in `STRIPE_PORTAL_CONFIGURATION`).

Webhook endpoint: `https://<site>/.netlify/functions/stripe-webhook`, events
`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
`customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `payment_method.attached`,
`customer.updated`, `charge.refunded`. Copy its signing secret to `STRIPE_WEBHOOK_SECRET`. The
function has a 26 s timeout (`netlify.toml`); Stripe retries on anything other than a 2xx, and
`payment_webhook_events` makes replays no-ops (a retry of a *failed* attempt is re-processed).

Locally:

```bash
stripe listen --forward-to localhost:8888/.netlify/functions/stripe-webhook   # prints whsec_…
STRIPE_SECRET_KEY=sk_test_… STRIPE_WEBHOOK_SECRET=whsec_… STRIPE_PRICE_WORKSPACE_MONTHLY=price_… netlify dev
```

Or with no Stripe account at all (`BILLING_PROVIDER=mock BILLING_MOCK_SECRET=dev netlify dev`): checkout
returns straight to `/settings?section=billing&mock_checkout=…`, and a mock webhook is a JSON
`NormalizedBillingEvent` POSTed to `stripe-webhook` with header `x-mock-signature: dev`
(`mockEvent()` in `utils/payments/mock.ts` builds the payloads; PR #85 has a curl example).

## Migrations

Run on the **dev** Neon branch first, in order, then on prod through `.env.production.local` as
`CLAUDE.md` describes (never paste a prod URL into `.env`):

```bash
node scripts/run-migration.mjs migrations/072_billing_accounts.sql
node scripts/run-migration.mjs migrations/073_ai_credit_ledger.sql
node scripts/run-migration.mjs migrations/074_metrc_writer_seats_and_permissions.sql
# then: SELECT count(*) FROM billing_accounts;  -- must equal SELECT count(*) FROM companies
```

072 backfills every existing company as `grandfathered / enterprise / active`; 073 references
`billing_invoices`; 074 references `users`, drops `metrc_connections_company_id_key` and adds the two
partial unique indexes. All three are `IF NOT EXISTS` and re-runnable. Deploy order is flexible:
code ahead of the migrations degrades to "no billing" (42P01/42703 fallbacks), but `metrc-connection`
POSTs after 074 need the merged `metrcConnectionStore` (its `ON CONFLICT` targets the partial
indexes), so deploy the code before or with 074, not after.

## Shadow → enforce runbook

1. **Shadow for 1–2 weeks.** Watch the function logs for `[ai-credits] settle …` lines (tokens and
   charged µcr per workflow) and `[billing] shadow: would refuse …` lines.
2. **Calibrate.** Compare the `MODEL_RATES` placeholders in `shared/billing/plans.ts` with the current
   Anthropic price sheet and Deepgram STT rate; set `RESERVE_CEILINGS` to roughly the p95 observed
   charge per workflow (a ceiling that is too low refuses calls a user could afford; too high blocks
   concurrent calls on small balances). Ship as a normal PR.
3. **Check the population.** `SELECT billing_mode, subscription_status, count(*) FROM billing_accounts
   GROUP BY 1,2` — every pre-existing tenant must be `grandfathered`; self-serve trials should have a
   `trial:<companyId>` grant in `ai_credit_grants`.
4. **Enforce on a preview first.** Set `BILLING_SHADOW_MODE=false` on a deploy preview with Stripe
   test keys; run the flow trial → checkout → `invoice.paid` → active with 1,000 credits → chat until
   402 → top-up pack → restored. Confirm a grandfathered company is untouched.
5. **Flip prod** by setting `BILLING_SHADOW_MODE=false` in Netlify and redeploying. Settings → Billing shows
   directors a "Billing preview" footnote while in shadow so support can tell the modes apart; balances are
   already honest because shadow settles burn grants.
6. **Roll back** by unsetting the variable; no data changes are needed.

## Polypay cutover (Phase 5, not built)

`billing_accounts.payment_provider` is per company, so Stripe and Polypay can coexist. When the five
spec questions in the brief (§5) are answered: add `utils/payments/polypay.ts` behind the same
`BillingProvider` interface and a `cron-billing-cycle.ts` that generates invoices and charges vaulted
tokens with `idempotencyKey = invoice.id`; set `DEFAULT_PAYMENT_PROVIDER=polypay` for new sign-ups
(wave 1); migrate existing Stripe workspaces by PAN export or a one-time re-vault banner with
`cancel_at_period_end` on Stripe (wave 2). Credits, ledger, seats and Metrc connections do not change.

## Follow-ups

- Exact per-minute Deepgram metering (each voice token settles a fixed 10-minute estimate today).
- Sign-up does not verify email addresses, so starter credits are gated only by the disposable-domain list. If
  trial abuse shows up, add an Auth0 verification step and gate `ensureStarterCredits` on it.
- A "Parse now" affordance for inbound supplier menus marked `skipped_no_credits`.
- The manifest picker's Review screen only shows the `error` string of a 402 from `t3-create-transfer`;
  surface `upgradePath`.
- `OnboardingWizard` step 1 keeps the facility name in `localStorage`; persist it once a company-rename
  endpoint exists.
- `metrc-sync-background` trusts the run id it is handed; add `isMetrcSyncBillable` there for defence in depth.
- Sub-entity read scoping (trim sees flower/trim packages only, extraction sees biomass/concentrates).
