# NeuroCann — Agentic Growth Strategy

A concrete, execution-ready growth operating system for a solo founder (Will) building B2B cannabis cultivation, harvest, trim, extraction, manifest, and compliance operations software. Grounded directly in what already ships in `will-cann/trim-tracker` and designed so autonomous agents handle distribution, research, signal monitoring, and drafting while Will owns customer conversations, demos, and approval gates.

**Audience:** founder (Will), growth/product engineering
**Last audited against codebase:** 2026-12-19 (`main` @ `9bc1f52`, including PR #73 manifest telemetry)
**Companion docs:** `docs/sales-marketing/blog-content-plan.md`, `docs/briefs/free-tier-plg-funnels.md`, `docs/llm-plugin.md`, `docs/manifest-t3.md`, `docs/metrc-sync.md`, `growth/README.md`

---

## Executive Summary & Codebase Audit

Before proposing new growth machinery, here is an honest audit of what already exists in `will-cann/trim-tracker` versus the specific gaps blocking compounding distribution.

| Pillar | What Ships Today in `trim-tracker` | Key Gaps Blocking Growth |
| --- | --- | --- |
| **Growth Backend (`growth/`)** | Standalone Node + Hono + Graphile Worker + Railway Postgres service (`growth/src/server.ts`, `worker.ts`, `migrations/001_core.sql`). Handles `/demo` submissions via Netlify proxy (`/api/growth/v1/demo-requests`), 2-step Claude web-search enrichment + 0–100 fit scoring (`growth/src/enrich/claudeResearch.ts`), reactive Socrata license lookups (`growth/src/enrich/licenses/socrata.ts`), one-way Attio sync (`growth/src/attio.ts`), daily digest (`14:00 UTC`), and 9 private MCP tools (`growth/src/mcp/tools.ts`) + CLI (`growth/bin/growth.ts`). | Reactive only (enriches after a demo request arrives). No proactive state license ingestion or non-Socrata adapters (MO, CO, MI, OK). No signal table, outreach draft/approval queue, or multi-step email sequencer. Attio v2 payloads not yet verified against a live workspace. No bridge receiving product usage milestones from the Neon product DB. |
| **Agent / LLM Plugin (`/mcp`)** | Stateless Streamable HTTP MCP server (`netlify/functions/mcp.ts`) + RFC 9728 OAuth discovery (`oauth-protected-resource.ts`) + Auth0 OAuth 2.1 (`read:facility`, `write:tasks`) + `nck_…` API keys (`utils/apiKeys.ts`). Ships 6 database-free public calculators (`utils/mcpPublicTools.ts`: `about_neurocann`, `plan_extraction_inputs`, `estimate_dry_weight`, `estimate_harvest_yield`, `plan_harvest_timeline`, `estimate_trim_labor`) and 12+ authenticated facility tools (`utils/mcpTools.ts`). | Not submitted to ChatGPT Apps Directory or Claude connectors yet. Missing required submission artifacts (`docs/llm-plugin.md`): `/privacy` and `/terms` pages, MFA-free seeded demo account, `public/.well-known/openai-apps-challenge`. Anonymous tool calls are not counted (no demand visibility). Calculators exist only over JSON-RPC, not as crawlable web tools. |
| **Self-Serve Wedge (`/manifest` + Metrc via T3)** | Standalone mobile/desktop picker (`src/manifest/`, `netlify.toml` `/manifest`), Apex invoice PDF/photo vision reader (`parse-pick-list.ts`), lot-first 7-digit UI, scan-first mode, Apex tag-range checking, Lucid Green QR detection, vault walk ordering, three-way Metrc/Apex/invoice reconciliation (`lib/reconcile.ts`), `.t3csv` export, and T3 dry-run validation + live transfer submit (`t3-create-transfer.ts`). Self-serve Metrc connection (`ConnectMetrcGate`, `metrc-connection.ts`, AES-256-GCM in `metrc_connections`) + 15-min read sync (`cron-metrc-sync`). **PR #73 (`migrations/071_manifest_sessions.sql`)** adds `manifest_sessions`, `manifest_events`, 16 categorized issue types (`shared/manifest/telemetry.ts`), `Reports → Manifest` (`ManifestOutcomes.tsx`), and 4 nightly `metric_snapshots` keys (`utils/metrics.ts`). | No public `/tools/manifest` landing page or `?sample=1` synthetic-sample entry (`SAMPLE_PICKLIST_CSV` is still a real Proper order; `free-tier-plg-funnels.md` flags terms/disclaimer and synthetic sample as pre-release fixes). Product telemetry in Neon is isolated from `growth/`—high-value outcomes (e.g., wrong-lot or lab-failed cases caught) do not trigger automated follow-ups, "show your boss" reports, or expansion workflows. No GrowerIQ or BioTrack adapter yet. |
| **Content, Positioning & SEO (`docs/sales-marketing/`, `src/content/blog/`)** | 13 module enablement docs (`docs/sales-marketing/modules/*.md`), strict operator-first blog plan with Learnings Bank (`blog-content-plan.md`), 8 published posts (`src/content/blog/*.md`), updated `LandingPage.tsx` (now featuring METRC via T3 and blog teaser), and `/demo` form (`DemoRequestPage.tsx`). | SPA renders only a `<noscript>` block to non-JS crawlers (`index.html`); `/blog/*` and `/demo` are client-rendered only (`src/lib/publicRouter.ts`). No `public/llms.txt`, `public/robots.txt`, `public/sitemap.xml`, or JSON-LD structured data (`src/lib/documentHead.ts`). Zero public-site analytics. Note: `docs/sales-marketing/README.md` safe/unsafe claims table (2026-09-25) predates self-serve T3 Metrc read sync and `/manifest` transfers and should be refreshed. |

---

## Core Thesis: Out-Distributing Legacy Cannabis ERPs as a Solo Founder

Legacy cannabis ERP and compliance vendors (Dutchie, Flowhub, BioTrack, Flourish, Distru, Canix, GrowFlow) carry a fixed cost structure: outbound SDR teams, field AEs, trade-show booths, long implementation services, and annual enterprise contracts. That structure forces two weaknesses NeuroCann can exploit directly:

1. **They cannot afford narrow, zero-implementation entry points.** A vendor paying sales commissions on $30k+ ACV contracts cannot sell a warehouse lead a 5-minute Apex-to-Metrc manifest picker or give away free demand-backward extraction calculators inside ChatGPT.
2. **They treat AI as a marketing bullet, not a distribution channel or GTM runtime.** None of them run a public MCP server that answers operator math inside ChatGPT/Claude, and none of them run an agent-native CRM where every public license, job posting, and product outcome feeds directly into a founder's Claude Code session.

### The Solo-Founder Agentic Loop

NeuroCann already owns the three hardest pieces of an agentic growth engine: an agent-operated growth server (`growth/`), an agent-accessible product endpoint (`/mcp`), and an instrumented operational wedge (`/manifest` + PR #73 telemetry). The strategy connects those existing pieces into one closed loop:

```
  [1. AGENT-NATIVE & WEDGE ENTRY]        [2. SIGNAL CAPTURE]              [3. AGENT RESEARCH & DRAFT]       [4. WILL (HUMAN-IN-THE-LOOP)]
  • ChatGPT / Claude MCP calculators     • Public license registries      • growth/ Graphile Worker         • 10-min morning review via
  • Crawlable /tools/* & /blog/*         • Job boards & state bulletins   • Claude web search + fit score     growth MCP / daily digest
  • /manifest picker + counterparty      • PR #73 manifest_sessions       • Operator-voice drafts grounded    • Approve outreach / expansion
    artifacts + MO 2027 audit wedge        & metric_snapshots milestones    in exact license/ROI facts        • Run 30-min live floor demos
```

### Operating Guardrails

- **Precision over volume.** As `docs/briefs/free-tier-plg-funnels.md` rightly observes, licensed cultivation and extraction operators are numbered in the thousands nationally, not millions. The industry is small and operators talk to each other. Sending 20 highly researched, factually accurate notes per week beats blasting 2,000 templated emails.
- **Operator voice, never AI slop.** Every public page, calculator, blog post, and outbound email follows `docs/sales-marketing/blog-content-plan.md`: concrete numbers in the first hundred words, complete sentences, zero hype words, zero unshipped claims.
- **Strict data boundaries.** Customer operational data lives in Neon (`trim-tracker`); NeuroCann's prospect/sales data lives in Railway Postgres (`growth/`). Any product-to-growth signal bridge sends only company-level aggregate milestones (never package tags, wholesale prices, strain recipes, or counterparty details without explicit opt-in).
- **Never displace live customer deployments.** Growth automation runs in small, reversible increments and never pulls engineering away from active design partners (e.g., Proper Brands in Missouri, Maryland extraction deployment).

---

## Pillar 1: Agent-Native Product Distribution (AEO / MCP / Directory Loops)

Cultivators, extraction leads, and compliance admins already type operational math into ChatGPT and Claude ("how much fresh frozen do I need for 1,000 half-gram rosin carts?", "how many trimmers to clear 40 lbs in 3 days?"). NeuroCann already built `/mcp` to intercept those exact prompts (`netlify/functions/mcp.ts` + `utils/mcpPublicTools.ts`). Right now the server is dark to anyone who doesn't manually paste `https://neurocann.app/mcp`.

### 1.1 Unblock ChatGPT Apps Directory & Claude Connector Listings

Everything needed for OAuth 2.1, RFC 9728 discovery, `securitySchemes`, tool annotations, and host-specific challenges (`_meta["mcp/www_authenticate"]` vs. HTTP 401 `WWW-Authenticate`) is already shipped and tested (`netlify/functions/__tests__/mcp.test.ts`). Only four prerequisites remain (`docs/llm-plugin.md`):

1. **Ship `/privacy` and `/terms` public pages** in `src/lib/publicRouter.ts` and `src/components/public/` (linked from `PublicFooter.tsx`). Include explicit language covering AI tool inputs, Auth0 authentication, Metrc/T3 credential handling, and the regulatory-filing disclaimer required by `free-tier-plg-funnels.md`.
2. **Provision a clean, MFA-free reviewer demo account** seeded with realistic facility data (plants across rooms, active harvest, trim sessions, extraction runs, packages, sample manifest outcomes) for OpenAI and Anthropic directory reviewers.
3. **Complete Auth0 tenant configuration** listed in `docs/llm-plugin.md` (Resource Parameter Compatibility Profile, Include Issuer, CIMD registration, `https://neurocann.app/mcp` API with `read:facility` + `write:tasks`, `MCP_RESOURCE` env var on Netlify) and drop `public/.well-known/openai-apps-challenge`.
4. **Submit to every high-impact MCP directory:**
   - OpenAI ChatGPT Apps Directory (highest organic discovery surface)
   - Anthropic Claude Connectors / MCP Directory
   - Official MCP Registry (`registry.modelcontextprotocol.io`), Smithery, Glama, and PulseMCP (where technical ops directors, consultants, and integrators discover servers for Claude Code and Cursor)

### 1.2 Expand Public Calculators & Dual-Surface Them on the Web

Today `netlify/functions/utils/mcpPublicTools.ts` holds 6 pure, database-free calculators. Extracting the calculation engine into `shared/calculators/` lets one source of truth power **both** `/mcp` tools and zero-login interactive web pages at `/tools/*`.

**High-intent public tools to add to `mcpPublicTools.ts` (and `/tools/*`):**

| Tool Name | Operator Question Answered | Conversion Bridge |
| --- | --- | --- |
| `estimate_extraction_cogs` | "At $100/lb fresh frozen and 3.8% rosin yield, what is my $/g COGS and wash/freeze-dryer ceiling?" (grounded in Learnings Bank `E1–E8`, `P2`) | "Connect NeuroCann to track actual $/g by strain and supplier." |
| `estimate_room_turnover_cost` | "What does a 7-day harvest-to-replant turnaround cost in lost annual cycles and revenue?" (grounded in Learnings Bank `F5` and `square-footage-times-time.md`) | "Voice Harvest Day cuts digital harvest overhead so rooms flip faster." |
| `calculate_supply_par_level` | "What par level and reorder quantity should I set for press bags, wash bags, and silicone paper given lead time and washes/week?" (Learnings Bank `E9`, `L2`) | "Let remote lab techs trigger reorders without a 15-minute phone call." |
| `validate_t3csv_preflight` | Validate pasted `.t3csv` rows (header shape, license pairs, duplicate/malformed tags, missing wholesale prices) before uploading to Metrc/T3. | "Skip CSV assembly—scan cases with `/manifest` and verify against Metrc live." |

**Instrument anonymous MCP demand (zero PII):** Add a lightweight, non-blocking counter on `tools/call` in `netlify/functions/mcp.ts` (recording `{ tool_name, client_hint, ok, date }` into a compact `mcp_public_usage` table or nightly rollup). Knowing whether `plan_extraction_inputs` gets 40 calls/week or 400 calls/week—and what `targetProduct` enum values win—tells Will which calculators and blog deep dives deserve effort next.

### 1.3 Answer Engine Optimization (AEO) & Crawlability Foundation

Right now `index.html` is a pure client-side SPA. AI search crawlers (`OAI-SearchBot`, `ClaudeBot`, `PerplexityBot`) and Googlebot either execute JS inconsistently or read only the 3-line `<noscript>` block on every route (`/blog/*`, `/demo`, `/tools/*`). Fix the crawlability foundation once:

1. **Static prerendering at build time:** Add a post-build prerender step in `vite.config.ts` / `scripts/prerender.mjs` that outputs real static HTML for `/`, `/blog`, every `/blog/<slug>` from `src/content/blog/`, `/demo`, `/privacy`, `/terms`, and every `/tools/*` page. Keep the SPA hydration path intact.
2. **`public/llms.txt` and `public/llms-full.txt`:** Publish machine-readable site indexes following the `llms.txt` convention:
   - What NeuroCann is (accurate to shipped capabilities: voice-first ops, plant map, harvest, trim, extraction, packages, ordering, Metrc read sync + manifest transfers via T3).
   - Direct MCP server URL (`https://neurocann.app/mcp`), OAuth discovery URL (`/.well-known/oauth-protected-resource`), and list of free `noauth` tools.
   - Canonical links to `/tools/*`, `/blog/*` deep dives, and `/demo`.
3. **`public/robots.txt` + generated `public/sitemap.xml`:** Explicitly allow `OAI-SearchBot`, `ChatGPT-User`, `ClaudeBot`, `PerplexityBot`, and `Googlebot` on all public routes while disallowing authenticated/app-only paths if needed. Generate `sitemap.xml` during `npm run build` from `src/content/blog/*.md` and static public routes.
4. **Structured Data (JSON-LD):** Extend `src/lib/documentHead.ts` to inject per-route `<script type="application/ld+json">`:
   - `/` → `Organization` + `SoftwareApplication` (category: BusinessApplication, operatingSystem: Web, featureList matching shipped modules).
   - `/blog/:slug` → `Article` (`datePublished`, `author`, `description`, `keywords`).
   - `/tools/*` → `WebApplication` + `FAQPage` (exact operator questions like "What is a .t3csv file?" and "How much fresh frozen makes 500g of rosin?").

### 1.4 Headless & Agent-to-Agent Workflows for Multi-Site Ops

Operators with technical directors, consultants, or multi-state labs increasingly run Claude Desktop, Claude Code, or Cursor as their daily command center. NeuroCann's `nck_…` API keys (`Settings → LLM Plugin`) already support this:

- Expose two high-value read tools in `netlify/functions/utils/mcpTools.ts`:
  - `get_manifest_outcomes` (wrapping `netlify/functions/utils/manifestAnalytics.ts` from PR #73) so an ops director can ask Claude: *"How many transfer discrepancies did our warehouse catch this week, and which SKU had the most wrong-lot scans?"*
  - `get_facility_metrics` (wrapping `utils/metrics.ts` `metric_snapshots`) so leadership can pull 30-day trends into weekly executive memos without logging in.
- Publish a concise `/blog` or `/docs` guide for multi-site ops consultants ("Connect your facilities to Claude in 2 minutes") showing how one consultant can query multiple client facilities via `nck_…` keys without touching Metrc's UI.

---

## Pillar 2: Self-Serve Wedge & Expansion Loops

### 2.1 The `/manifest` Wedge Mechanics

The `/manifest` picker is NeuroCann's sharpest land-and-expand wedge because it solves an acute, weekly, high-stress operational seam—reconciling Apex pick lists against physical cases and Metrc tags before a truck leaves the vault—**without requiring the customer to migrate their ERP or retrain their grow team.**

With `ConnectMetrcGate` + `T3_REGISTRATION_SECRET` (`docs/manifest-t3.md`) and 15-minute Metrc mirroring (`docs/metrc-sync.md`), a director can go from zero to live Metrc verification in under five minutes. The moment they connect, NeuroCann quietly mirrors their items, strains, locations, packages, plant batches, harvests, and plants—which means **the rest of NeuroCann is already populated with their real facility data the day they ask for a demo.**

**Pre-requisites before opening `/manifest` to public self-serve (from `docs/briefs/free-tier-plg-funnels.md`):**
1. Replace `SAMPLE_PICKLIST_CSV` and `DEFAULT_ROUTE` in `src/manifest/sample/proper4934.ts` with synthetic data (valid format, impossible tags, neutral route text) and add `?sample=1` deep-link support.
2. Add a one-time terms acceptance + plain-language regulatory-responsibility disclaimer on the export/submit screen.
3. Build a lightweight `/tools/manifest` landing page (20-second scan-to-export visual, "Try with sample order" CTA → `/manifest?sample=1`, "Sign in & connect Metrc" CTA → `/manifest`).

### 2.2 Turning PR #73 Telemetry Into Automated Follow-Up & Expansion Playbooks

PR #73 (`migrations/071_manifest_sessions.sql`, `shared/manifest/telemetry.ts`, `netlify/functions/utils/manifestAnalytics.ts`, `utils/metrics.ts`) built the exact instrumentation needed for product-led sales:
- Per-order `manifest_sessions` with `is_sample` separation, pick duration (`first_scan_at` → `completed_at`), `packages_scanned`, `wholesale_value`, `origin_licenses`, `buyer` / `buyer_license`, delivery outcomes (`exports_count`, `validations_count`, `transfers_submitted_count`), and high-water `issues_caught_counts` across 16 issue types (`wrong_lot`, `wrong_quantity`, `wrong_product`, `lab_failed`, `wrong_license`, `blocked_in_metrc`, `not_found`, `units_mismatch`, `invoice_mismatch`, `off_list_case`, etc.).
- Server-side `manifest_events` capturing every `parse-pick-list`, `parse-invoice`, `t3-verify-packages`, `t3-create-transfer`, and `send-manifest-email` call with `ok`, `duration_ms`, and `error_code`.
- Nightly 30-day rollups in `metric_snapshots` (`manifest.orders_30d`, `manifest.cases_30d`, `manifest.issues_caught_30d`, `manifest.transfers_submitted_30d`).

**Architecture: Product → Growth Milestone Bridge (Clean Separation)**
Add a scheduled Netlify function (or extend `cron-compute-metrics.ts` post-hook) that evaluates tenant-level threshold crossings in Neon and POSTs a signed, minimal milestone webhook (`POST /v1/internal/product-signals`, authenticated via shared secret) to `growth/`. The payload contains **only** company metadata + aggregate counts (never raw package tags, customer names, or dollar line items). `growth/` records an `activity` on the matching `organization` and enqueues a draft or founder alert.

| Trigger Condition (from `manifest_sessions` / `manifest_events` / `metrc_connections`) | What It Means | Automated Agent Action in `growth/` |
| --- | --- | --- |
| **Activation Stall:** `metrc_connections` active OR `is_sample = true` session exists, but `0` real sessions after 72 hours | Director connected or kicked tires, but warehouse pickers haven't run a real Apex PDF/CSV yet | Queue plain-text check-in draft to director (for Will's approval) offering a 10-min walkthrough with their actual Apex invoice PDF + tablet/scanner layout check. |
| **First Real Order Completed:** First `is_sample = false` session reaches `exported`, `emailed`, or `submitted` | Picker achieved real value on the floor | Alert Will in `daily_digest` with pick duration (`computePickSeconds`) and source kind (`pdf` vs `csv`); queue a short congratulatory note asking what felt rough on the vault floor. |
| **High-Severity Error Prevented:** `issues_caught_counts` contains `wrong_lot`, `lab_failed`, `wrong_license`, `blocked_in_metrc`, or `invoice_mismatch` (first time, or cumulative `>= 3` in 30d) | Concrete, defensible ROI—a compliance violation or rejected truck was prevented | Generate an executive **"Show your boss" ROI card** (from `get-manifest-analytics.ts`: orders picked, cases verified, wholesale value checked, prevented issues by type, median pick time) and queue an approval-gated email to the director/owner. |
| **Ready for Direct Submit:** `validations_count >= 5`, `validations_failed_count = 0`, `transfers_submitted_count = 0` | Facility trusts dry-run validation and is still manually importing `.t3csv` | Queue a targeted prompt explaining how to switch `Settings → Metrc` from `read-only` to `live` (with director-only submit gating) to eliminate the T3 Autofill step. |
| **Multi-License / Platform Expansion:** `origin_licenses` shows `>= 2` licenses (e.g., cultivation + manufacturing) AND `manifest.orders_30d >= 10` | Operational dependency established; 15-min Metrc sync has already populated their plants, harvests, and packages | Queue platform expansion outreach: *"Your vault ran 14 orders cleanly this month and your Metrc plants/harvests are already synced in NeuroCann—want a 20-min walkthrough of your live plant map and harvest/trim workflow on your own data?"* |
| **Friction / Failure Spike:** `>= 3` failed `manifest_events` (`ok = false`) in 24h (`pick_list_parsed`, `t3_status_checked`, `transfer_validated`) | Customer hit a broken PDF format, expired T3 password, or Metrc quirk | Immediate alert to Will with `error_code` and `event_type` so Will fixes it proactively before the picker reverts to paper. |

### 2.3 Counterparty Viral Loop (Two Licenses on Every Transfer)

Every wholesale manifest has two licensed facilities on it: the shipper (`origin_licenses`) and the receiver (`buyer_license`). Once `free-tier-plg-funnels.md` Experiment 2 & 3 clear:
- **Discreet artifact footer:** Every exported `.t3csv` cover email (`send-manifest-email.ts`) includes a single factual line: *"Generated with NeuroCann Manifest Picker — neurocann.app/tools/manifest."*
- **Opt-in receiver hand-off (`/r/:token`):** Let the shipper optionally send the receiving store a read-only, 14-day expiring case-verification link (wholesale prices redacted by default unless sender enables or recipient verifies destination license). When the receiving buyer opens `/r/:token`, they land directly in a receiving check-in flow—creating a zero-CAC acquisition loop from every active wholesale vendor to their 20–100 retail accounts.

### 2.4 Timely Compliance Disruption Wedge: Missouri's Jan–May 2027 Metrc → GrowerIQ Switch

Missouri's Division of Cannabis Regulation (DCR) transition from Metrc to GrowerIQ in January–May 2027 is an unusually timely wedge—and NeuroCann already has a live Missouri anchor customer in Proper Brands (`proper.neurocann.app`, `mo.metrc.com`).

**Why this window matters:** Every licensed Missouri cultivator, manufacturer, and dispensary (~300+ active facilities) faces five months of acute operational risk: dirty legacy Metrc inventory migrating into a brand-new state system, broken third-party ERP/Apex integrations, staff re-training, and transfer stalls. Operators who normally ignore software outreach for years will actively search for survival tools between December 2026 and May 2027.

**Strict honesty rule:** NeuroCann does **not** ship a GrowerIQ API integration today (current T3 integration is Metrc-only). Never imply GrowerIQ sync is live until built. Instead, execute a two-phase wedge that is 100% honest and immediately valuable:

1. **Phase A — Pre-Cutover Cleanup Wedge (Dec 2026 – Feb 2027): "Audit and clean your Metrc inventory before it migrates to GrowerIQ."**
   - *Operational hook:* Migrating ghost packages, mismatched Apex-to-Metrc lot records, and unallocated vault inventory into a new state track-and-trace system causes weeks of post-cutover freezes.
   - *Product fit today:* Self-serve T3 Metrc read sync mirrors every active MO package, plant batch, and harvest in 15 minutes; `/manifest` reconciles outgoing wholesale orders case-by-case against Metrc and Apex right now; Reports + Plant Map surface stale/ghost inventory before freeze date.
   - *Campaign asset:* Publish **"Missouri Metrc → GrowerIQ Pre-Cutover Inventory & Vault Audit Checklist"** (`/blog/missouri-metrc-to-groweriq-audit-checklist`) + target all active MO cultivation & manufacturing licensees via Pillar 3's registry workflow.
2. **Phase B — Cutover Continuity & Track-and-Trace-Agnostic Layer (Mar – May 2027):**
   - *Positioning:* *"Your floor operations—plant map, voice harvest day, trim accounting, extraction runs, vault picking—should not break every time a state re-bids its compliance contract."*
   - *Engineering hedge:* Isolate `src/manifest/lib/` and `netlify/functions/utils/metrcSync.ts` behind a clean compliance-provider interface (`ComplianceAdapter`), mirroring the adapter pattern already recommended in `free-tier-plg-funnels.md` and `docs/ROADMAP.md` (BioTrack evaluation). Use design-partner demand in MO (Proper + 2–3 MO prospects landed in Phase A) to decide whether to build a GrowerIQ CSV/API adapter next.
3. **Repeatable Playbook:** Treat Missouri 2027 as the template for future state regulatory shocks (state track-and-trace RFPs, BioTrack state changes, RFID/tagging rule updates, new adult-use market launches).

---

## Pillar 3: Autonomous Outbound & Signal-Based Prospecting

`growth/` already has Postgres, Graphile Worker, Claude web search + structured Zod extraction (`claudeResearch.ts`), Socrata license lookups (`socrata.ts`), SendGrid (`email.ts`), Attio sync (`attio.ts`), and private MCP tools (`tools.ts`). Today it sits idle until someone fills out `/demo`. Turning it into an autonomous outbound research-and-drafting engine requires extending the same service—not buying a separate sales stack.

### 3.1 Four High-Signal Prospecting Sources

Instead of buying stale lead lists, run scheduled Graphile Worker jobs (`growth/src/signals/`) that harvest verifiable operational signals from public sources:

| Signal Source | Priority Jurisdictions / Targets | Concrete Buying Trigger | Implementation Path in `growth/` |
| --- | --- | --- | --- |
| **1. Public State License Registries** | **MO** (DHSS/DCR CSV/XLSX — urgent 2027 GrowerIQ window), **CO** (MED active business license list), **MI** (CRA active grower/processor registry), **OK** (OMMA commercial licensee list), plus **MD / WA / MA / CA** Socrata open-data portals | New cultivation or processing license issued (greenfield, no entrenched ERP); existing operator adding a 2nd/3rd license; license status flip to active; MO licensees facing Jan–May 2027 cutover. | Extend `growth/src/enrich/licenses/` with `CsvLicenseSource` / state-specific parsers alongside `SocrataLicenseSource`. Add weekly `sync_license_registries` cron job in `growth/src/worker.ts` that diffs against `licenses` table and records `new_license` / `multi_license` signals. |
| **2. Cannabis Job Postings** | Vangst, Indeed, LinkedIn public job feeds for cultivation & manufacturing ops | Hiring "METRC Compliance Specialist", "Fulfillment / Manifest Coordinator (Apex + Metrc)", "Trim Manager", "Extraction Lead", or "Continuous Improvement". Signals $55k–$90k/yr of manual seam labor. | Weekly `scan_job_signals` Graphile job (Claude web search or structured feed queries scoped to target states) matching companies to `organizations` and logging `hiring_compliance` / `hiring_trim` / `hiring_extraction` signals with job URL. |
| **3. Compliance & Market News** | State regulator bulletins (MO DCR, CO MED, MI CRA, MD MCA), MJBizDaily, Grown In, Green Market Report | State T&T cutover notices, new facility buildouts, M&A (two facilities/ERPs merging), voluntary recalls or compliance hold spikes, Apex/Metrc workflow pain mentions. | Weekly `scan_compliance_news` job producing a structured digest of affected operators + state deadlines, linking relevant orgs in `growth/`. |
| **4. First-Party Product & Intent Signals** | `neurocann.app` (`/demo`, `/tools/*`, `/mcp`), `/manifest` telemetry (PR #73) | Demo request, repeat calculator usage, manifest ROI milestone, or multi-license activation. | Already partially wired (`/demo`); add `/v1/internal/product-signals` webhook endpoint in `growth/src/server.ts`. |

### 3.2 Agentic Research → Draft → Human-Approval Workflow

Add three small tables to `growth/migrations/002_outbound_signals.sql`:
- `prospect_signals (id, organization_id, signal_type, state, summary, source_url, score_delta, detected_at, processed_at)`
- `outreach_drafts (id, organization_id, person_id, signal_id, sequence_name, step_number, subject, body, status ['pending_approval','approved','scheduled','sent','replied','rejected','canceled'], approved_at, scheduled_for, sent_at, sendgrid_message_id)`
- `suppression_list (email_or_domain PRIMARY KEY, reason ['unsubscribed','bounced','do_not_contact','competitor'], created_at)`

**End-to-end automated pipeline:**
1. **Signal Intake & Triage (`score_signals`):** Filter strictly for ICP—active licensed cultivators, extractors/manufacturers, and vertically integrated operators (exclude retail-only dispensaries unless arriving via a `/manifest` counterparty loop, hemp/CBD, and ancillary vendors—matching `RESEARCH_SYSTEM` in `claudeResearch.ts`).
2. **Cost-Controlled Enrichment (`enrich_organization`):** Run Claude web research only on newly prioritized orgs (capped at e.g. 20/week). Use Sonnet (`ENRICH_BULK_MODEL`) for cold registry enrichment to keep cost under ~$0.05–$0.10/org, reserving `claude-opus-5-5` for inbound `/demo` requests and top-tier accounts (`fit_score >= 75`).
3. **Contact Identification:** During enrichment, identify the operational champion (Director of Cultivation, Director of Operations, Compliance Manager, Extraction Lead, VP Supply Chain) from public company sites, press releases, and LinkedIn references. Verify deliverability before queuing (never guess-blast catch-all domains).
4. **Draft Generation (`draft_outreach`):** Claude drafts a 3–5 sentence plain-text email following strict constraints:
   - Opens with the **specific verified signal** (e.g., their MO cultivation + manufacturing licenses ahead of the 2027 GrowerIQ switch, or their open Metrc fulfillment coordinator role).
   - Offers **one concrete, free, immediately useful asset** (a relevant Floor Note, a calculator URL, or the `/manifest` picker for Apex→Metrc transfers)—not a generic "can I steal 15 minutes to show you our AI platform?"
   - Checked automatically against `docs/sales-marketing/README.md` safe/unsafe claims and `suppression_list`.
   - Written to `outreach_drafts` with `status = 'pending_approval'`. **Agents never send cold emails autonomously.**
5. **Will's 10-Minute Daily Review (via `growth` MCP in Claude Code):**
   Add 4 tools to `growth/src/mcp/tools.ts`:
   - `list_outreach_drafts` (pending approval, grouped with org fit score, licenses, and signal citation)
   - `approve_outreach_draft` (optional inline edits + schedules send window via Graphile Worker `run_at`)
   - `reject_outreach_draft` (with reason logged so prompts improve)
   - `suppress_contact` (permanent opt-out / do-not-contact)
6. **Scheduled Execution & Reply Handling:**
   - Approved drafts send spaced out across business hours (`08:30–11:30` local state time) via Graphile Worker `send_outreach_step`.
   - Optional 2-step follow-up (Day 4, Day 10) is pre-drafted and approved in the same bundle, and **auto-canceled immediately** if an inbound reply arrives.
   - Inbound replies route through SendGrid Inbound Parse (same architecture as `netlify/functions/receive-email.ts`) to `POST /v1/inbound-email` on `growth/`, writing to `conversations` + `messages`, canceling remaining sequence steps, syncing to Attio, and emailing Will immediately with a suggested reply + prefilled `DEMO_SCHEDULING_URL`.

### 3.3 Compliance, Deliverability & Reputation Rules (Non-Negotiable)

- **Isolate sending reputation:** Never send cold outreach from `neurocann.app` (which carries Auth0 team invites, `/manifest` emails, and `/demo` confirmations). Register and warm a sibling domain (e.g., `neurocannmail.com` or `getneurocann.com`) with dedicated SPF/DKIM/DMARC for `growth/` outbound sequences.
- **Strict CAN-SPAM & anti-spam hygiene:** Every outbound email includes accurate sender identity (`Will @ NeuroCann`), a real physical business address in the footer, and a plain-text opt-out line ("Reply 'stop' and I won't email again"). Opt-outs and hard bounces write immediately to `suppression_list` and block future sends across all sequences.
- **Hard volume caps:** Max 20–30 new cold contacts/day across the warmed domain, max 2 people per company, max 3 touches per sequence, 90-day cooldown before re-contacting.
- **Zero deceptive automation:** No fake "Re:" subject lines, no fabricated familiarity, no scraping behind authenticated portals or violating state portal rate limits, and zero unverified compliance claims.

---

## Pillar 4: Agentic Content & Programmatic SEO

`docs/sales-marketing/blog-content-plan.md` already defines a winning editorial moat: operator-first writing that passes the "worth reading even if you never buy NeuroCann" test. The goal of agentic content is **not** to flood `/blog` with generic SEO articles—that destroys the credibility already earned by posts like `a-nug-in-the-glove.md` and `square-footage-times-time.md`. Instead, separate content into three distinct tiers with clear boundaries on what agents generate versus what Will owns.

### Tier 1: Editorial Floor Notes & Deep Dives (`/blog/*`) — Agent-Assisted Capture, Human-Authored Truth

Keep the 3:1 rhythm (3 Floor Notes : 1 Deep Dive = 12 posts/quarter) from `blog-content-plan.md`, and remove the blank-page bottleneck using agents:
1. **Granola / Voice-Memo Ingestion → Learnings Bank:** Wire the planned Granola webhook into `growth/` (`conversations.external_source = 'granola'`, already schema-supported in `001_core.sql`). After every customer or SME call, run an extraction prompt that pulls anonymized operator learnings (firm vs. ballpark numbers, quotes, failure modes) and opens a draft PR appending entries to Section 11 of `docs/sales-marketing/blog-content-plan.md`.
2. **Drafting & Automated Pre-Publish Gate:** An agent drafts each week's Floor Note from a Learnings Bank ID following the exact series shape (`floor-math`, `rule-of-thumb`, `what-went-wrong`, `on-the-calendar`), runs a claims check against `docs/sales-marketing/modules/*.md`, validates frontmatter via `src/lib/__tests__/blog.test.ts`, and opens a PR with `draft: true`. Will edits for truth and removes `draft: true` to publish.
3. **Distribution Multiplier:** On merge of a new post, an agent automatically generates (a) a short LinkedIn operator-note draft for Will's review, (b) a 2-sentence snippet tagged by pillar so `growth/` can attach relevant posts to outbound drafts, and (c) an updated `sitemap.xml` + `llms.txt` entry at build time.

### Tier 2: Interactive Calculators & Free Seam Tools (`/tools/*`) — Compounding High-Intent Search & AEO

Every public calculator in `netlify/functions/utils/mcpPublicTools.ts` targets high-intent operational queries that legacy ERPs ignore because they chase "cannabis ERP" keywords instead:

| URL | Shared Engine | Target Operator Queries |
| --- | --- | --- |
| `/tools` | Hub page | "free cannabis cultivation calculators", "cannabis extraction tools" |
| `/tools/extraction-planner` | `shared/calculators/extraction.ts` | "how much fresh frozen for 500g rosin", "live rosin yield calculator", "solventless COGS calculator" |
| `/tools/dry-weight` | `shared/calculators/harvest.ts` | "cannabis wet to dry weight calculator", "75% moisture loss trim schedule" |
| `/tools/harvest-yield` | `shared/calculators/harvest.ts` | "cannabis canopy yield calculator", "flower trim shake split estimator" |
| `/tools/harvest-timeline` | `shared/calculators/timeline.ts` | "cannabis flip to harvest calendar", "harvest dry cure schedule calculator" |
| `/tools/trim-labor` | `shared/calculators/trim.ts` | "cannabis trim labor calculator", "grams per trimmer hour crew sizing" |
| `/tools/manifest` | Landing for `/manifest` | "Apex pick list to Metrc transfer", "T3 CSV form fill manifest picker" |
| `/tools/validate` | `src/manifest/lib/t3csv.ts` | "validate t3csv before Metrc", "Metrc transfer CSV error checker" |

Each tool page is statically prerendered with: interactive browser calculator (zero login), worked operator example table, explicit assumptions, FAQPage JSON-LD, a "Use this inside ChatGPT or Claude via NeuroCann MCP" box, and a context-tagged CTA (`demoPath('tool-extraction-planner')`).

### Tier 3: Programmatic Compliance Guides & Anonymized Benchmarks (`/guides/*`)

Programmatic pages work in cannabis **only** when every page contains concrete, state-specific regulatory facts or real facility numbers—never thin city-name swaps.

1. **Timely Regulatory Transition Hubs (Launch First — Dec 2026 / Q1 2027):**
   - `/guides/missouri-metrc-to-groweriq` — Comprehensive Missouri Jan–May 2027 transition playbook: key dates, pre-cutover Metrc package/lot/plant audit checklist, Apex-to-transfer reconciliation steps, and what data to export/archive before cutover. Updated by a weekly agent monitoring MO DCR bulletins (PR-reviewed by Will).
2. **State Track-and-Trace Operational Reference Pages (`/guides/states/<state>`):**
   - Start with the 8 priority states (`mo`, `co`, `mi`, `ok`, `md`, `ca`, `ma`, `wa`). Each page is generated from a structured JSON/TS registry (`src/content/guides/states/*.json`) covering: active track-and-trace system (Metrc vs. BioTrack vs. transitioning), T3 support status, official license lookup link, testing batch rules, transfer manifest nuances, and relevant NeuroCann calculators/posts.
   - An agent checks state regulator URLs monthly for policy changes and opens a diff PR when something changes.
3. **Anonymized Operational Benchmarks (Density-Gated, `N >= 5` Facilities):**
   - Per `free-tier-plg-funnels.md`, never fake benchmarks before density exists. Once 5+ facilities opt in or cross volume thresholds, publish quarterly benchmark reports computed directly from anonymized aggregates:
     - **Manifest Discrepancy Benchmark** (from `manifest_sessions.issues_caught_counts`): frequency of wrong-lot, wrong-quantity, lab-failed, and invoice-mismatch errors caught per 100 wholesale cases.
     - **Trim Floor Productivity & Split Benchmark** (from `trim_sessions` / `metric_snapshots`): quartile bands for hand vs. machine g/hr and flower/trim/shake/waste ratios.
     - **Solventless Yield-by-Route Reference** (starting with labeled Learnings Bank ballparks, graduating to opt-in extraction run bands).
   - These reports become the highest-authority citations for AI answer engines (ChatGPT/Perplexity/Claude) and natural press/newsletter links.

---

## Pillar 5: 30 / 60 / 90-Day Prioritized Build Plan

Each initiative is ranked within its phase by impact-to-complexity ratio. Difficulty is characterized by subsystems touched, invasiveness, and dependencies.

### Days 1–30: Unblock Discovery, Ship the Missouri Wedge, Wire Telemetry Loops

*Goal: Make what NeuroCann already built discoverable by AI assistants and crawlers, capture the Missouri 2027 compliance window immediately, and connect PR #73 telemetry to sales follow-up.*

| Rank | Initiative | Pillar | Scope & Complexity | Expected Impact | Metrics & Gate | Exact Files / Systems in `trim-tracker` |
| --- | --- | --- | --- | --- | --- | --- |
| **1.1** | **ChatGPT Apps & Claude Directory Launch** (`/privacy`, `/terms`, demo tenant, Auth0 OAuth toggles, `.well-known/openai-apps-challenge`, submission) | AEO / MCP | **Low** — 2 static React routes + footer links + Auth0/Netlify ops config + seed script. Non-invasive. | Turns dormant `/mcp` server into an always-on organic discovery channel inside ChatGPT and Claude. | Approved in ChatGPT Apps Directory & Claude connectors; `>= 50` weekly public tool calls within 30 days of approval. | `src/lib/publicRouter.ts`, `src/components/public/PublicSite.tsx`, `PublicFooter.tsx`, `public/.well-known/`, `netlify/functions/mcp.ts`, `docs/llm-plugin.md` |
| **1.2** | **AEO & Crawlability Foundation** (`llms.txt`, `robots.txt`, generated `sitemap.xml`, JSON-LD in `documentHead.ts`, build-time static prerender of `/`, `/blog/*`, `/demo`) | AEO / SEO | **Medium** — Build script + Vite hook + `<head>` JSON-LD helper; must preserve SPA hydration and Netlify redirect order. | Makes landing page, 8 blog posts, and future tool pages legible to Googlebot, OAI-SearchBot, ClaudeBot, and PerplexityBot. | 100% of public URLs return full HTML via `curl` (no empty `#root`); indexed in Search Console; zero hydration regressions (`npm test` + `npm run build`). | `index.html`, `public/llms.txt`, `public/robots.txt`, `src/lib/documentHead.ts`, `vite.config.ts`, `netlify.toml`, `scripts/prerender.mjs` |
| **1.3** | **Missouri Metrc → GrowerIQ Pre-Cutover Wedge** (publish MO audit checklist guide + ingest MO DHSS active cultivation/manufacturing license list into `growth/` + run first human-approved MO outreach batch) | Wedge + Outbound | **Low–Medium** — 1 Deep Dive/guide markdown file + 1 CSV license parser in `growth/` + manual/CLI review of first 30 drafts. | Captures urgent Jan–May 2027 MO buyer intent while Proper Brands provides live local proof. | 100% of active MO cultivation/manufacturing licenses loaded in `growth/` `licenses`; `>= 30` personalized MO notes approved & sent; `>= 5` replies / `>= 2` MO demos booked. | `src/content/blog/` (or `src/content/guides/`), `growth/src/enrich/licenses/`, `growth/src/mcp/tools.ts`, `growth/src/email.ts` |
| **1.4** | **`/manifest` Self-Serve Hygiene + PR #73 → `growth/` Milestone Bridge** (synthetic sample + `?sample=1`, export terms/disclaimer, `/tools/manifest` landing page, nightly milestone webhook from Neon `manifest_sessions` → `growth/`) | Wedge / PLG | **Medium** — Touches `src/manifest/sample/`, `ReviewScreen.tsx`, new public landing route, and a read-only aggregate webhook sender in `netlify/functions/` + receiver in `growth/src/server.ts`. | Removes legal/sample-data risk on `/manifest` and turns every prevented Metrc error or completed order into an automatic sales/expansion trigger. | 0 sample-data leaks; 100% of activation stalls, ROI catches (`issues_caught >= 3`), and failure spikes surface in `growth/` `daily_digest` within 24h. | `src/manifest/sample/proper4934.ts`, `src/manifest/components/ReviewScreen.tsx`, `migrations/071_manifest_sessions.sql`, `netlify/functions/cron-compute-metrics.ts`, `netlify/functions/utils/manifestAnalytics.ts`, `growth/src/server.ts` |
| **1.5** | **Verify Live Attio Sync + Anonymous MCP Tool Telemetry + Public-Site Analytics** | Infra / Measurement | **Low** — Verify `growth/src/attio.ts` against live workspace; add lightweight counter in `mcp.ts`; add first-party `track-event` or privacy-safe pageview counter on public site. | Eliminates growth blind spots across `/blog`, `/tools`, `/mcp`, and CRM pipeline before scaling outbound or content. | Attio `attio_sync_error` count = 0; weekly counts visible in `growth` `pipeline_summary` for public MCP calls, blog reads, and `/demo` conversion rate. | `growth/src/attio.ts`, `netlify/functions/mcp.ts`, `growth/src/mcp/tools.ts`, `docs/sales-marketing/README.md` (refresh safe/unsafe claims table) |

### Days 31–60: Dual-Surface Calculators, Outbound Approval Engine & State Registry Scrapers

*Goal: Turn `mcpPublicTools.ts` into a crawlable web calculator suite and upgrade `growth/` from reactive demo intake to a controlled, multi-state signal-to-draft machine.*

| Rank | Initiative | Pillar | Scope & Complexity | Expected Impact | Metrics & Gate | Exact Files / Systems in `trim-tracker` |
| --- | --- | --- | --- | --- | --- | --- |
| **2.1** | **Extract `shared/calculators/` & Ship `/tools/*` Web Suite** (extraction planner, dry weight, harvest yield, harvest timeline, trim labor + add `estimate_extraction_cogs`, `estimate_room_turnover_cost`, `calculate_supply_par_level`, `validate_t3csv_preflight` to both web & `/mcp`) | AEO + Content | **Medium** — Move pure math out of `netlify/functions/utils/mcpPublicTools.ts` into `shared/calculators/`; build 6–8 lightweight React pages + `/tools` hub + prerender entries + FAQPage JSON-LD. | Creates 8 permanent, linkable, zero-login SEO/AEO landing surfaces that match how operators actually search and share tools. | All tools pass shared unit tests; `>= 200` monthly interactive calculations across web + MCP; `>= 3%` click-through to `/demo` or `/manifest`. | `shared/calculators/`, `netlify/functions/utils/mcpPublicTools.ts`, `src/components/public/`, `src/lib/publicRouter.ts`, `scripts/prerender.mjs` |
| **2.2** | **Autonomous Outbound Approval Engine in `growth/`** (`002_outbound_signals.sql`: `prospect_signals`, `outreach_drafts`, `suppression_list`; dedicated outreach sending domain; `draft_outreach` + `send_outreach_step` jobs; 4 approval MCP tools; SendGrid inbound reply handler) | Outbound | **High** — New migration, worker jobs, inbound email route, DNS/domain warmup, and 4 MCP tools in `growth/`. Isolated to `growth/` so zero risk to main product app. | Enables Will to run 80–120 deeply researched, personalized outbound conversations/month in ~10 minutes/day with strict compliance and zero spam risk. | `< 1%` bounce rate; `< 0.2%` complaint rate; `>= 12%` positive/neutral reply rate on signal-backed outreach; 0 unapproved sends. | `growth/migrations/002_outbound_signals.sql`, `growth/src/jobs.ts`, `growth/src/worker.ts`, `growth/src/email.ts`, `growth/src/server.ts`, `growth/src/mcp/tools.ts`, `growth/bin/growth.ts` |
| **2.3** | **Multi-State License Registry & Job Signal Monitors** (weekly scheduled syncs for CO MED, MI CRA, OK OMMA, MD/WA/MA Socrata portals + weekly compliance/trim/extraction job-posting monitor) | Outbound | **Medium** — Per-state adapters implementing `LicenseSource` + diff logic + scheduled Graphile Worker crons + Sonnet bulk-enrichment cost cap. | Continuous stream of high-intent greenfield and expansion triggers (new licenses, multi-license additions, compliance hiring) without buying lead databases. | `>= 4` priority state registries syncing weekly without manual intervention; `>= 25` net-new qualified high-signal orgs (`fit_score >= 70`) queued per month; enrichment spend `< $0.15`/org. | `growth/src/enrich/licenses/`, `growth/src/enrich/claudeResearch.ts`, `growth/src/worker.ts`, `growth/.env.example` |
| **2.4** | **Automated "Show Your Boss" Monthly Manifest Outcomes Digest** (scheduled PDF/email summary built from `get-manifest-analytics.ts` + in-app copy/share card + `get_manifest_outcomes` & `get_facility_metrics` authenticated MCP tools) | Wedge / Expansion | **Medium** — Extends `ManifestOutcomes.tsx`, `manifestAnalytics.ts`, `mcpTools.ts`, and SendGrid template. Reuses PR #73 aggregation without schema changes. | Turns warehouse picker wins into executive visibility for CFOs/owners—driving expansion from `/manifest` to full cultivation/harvest/trim subscriptions. | Sent to 100% of active manifest tenants monthly; `>= 25%` of active `/manifest` companies book a full-platform walkthrough within 60 days of hitting 10 real orders. | `netlify/functions/utils/manifestAnalytics.ts`, `netlify/functions/utils/mcpTools.ts`, `src/components/Reports/ManifestOutcomes.tsx`, `netlify/functions/utils/email.ts` |

### Days 61–90: Counterparty Loops, Programmatic State Guides & Benchmark Authority

*Goal: Compound inbound authority through state compliance hubs, Granola-to-blog automation, and counterparty-driven acquisition—gated on real validation from Days 1–60.*

| Rank | Initiative | Pillar | Scope & Complexity | Expected Impact | Metrics & Gate | Exact Files / Systems in `trim-tracker` |
| --- | --- | --- | --- | --- | --- | --- |
| **3.1** | **Programmatic State Compliance Reference Hubs (`/guides/states/<state>`)** (8 priority states: MO, CO, MI, OK, MD, CA, MA, WA + monthly regulator-change monitor opening diff PRs) | Content / AEO | **Medium** — Structured JSON content schema + prerendered React template + scheduled monitor script. Low risk to app runtime. | Captures long-tail operational compliance searches and establishes NeuroCann as the cited reference for state track-and-trace workflows in AI answers. | 8 state guides live, prerendered, and linked from `llms.txt` and `sitemap.xml`; steady month-over-month growth in organic impressions and `/tools/*` referrals. | `src/content/guides/states/`, `src/components/public/`, `src/lib/publicRouter.ts`, `public/llms.txt`, `scripts/prerender.mjs` |
| **3.2** | **Granola → Learnings Bank → Draft PR Content Pipeline** (webhook receiver in `growth/` for Granola call notes → automated anonymized Learnings Bank extraction + weekly Floor Note draft PRs) | Content | **Low–Medium** — `conversations.external_source` already exists in `growth/migrations/001_core.sql`; add webhook route + extraction prompt + PR template workflow. | Keeps the 1-post/week cadence in `blog-content-plan.md` running reliably without consuming Will's writing hours, sourced 100% from real operator conversations. | `>= 1` Floor Note/week + `1` Deep Dive/month published on schedule; zero anonymization or unshipped-claim violations. | `growth/src/server.ts`, `docs/sales-marketing/blog-content-plan.md`, `src/content/blog/`, `src/lib/__tests__/blog.test.ts` |
| **3.3** | **Counterparty Hand-Off Receipt Link (`/r/:token`) & Receiving Check-In Prototype** *(Gated on `free-tier-plg-funnels.md` Experiments 2, 3, and 5)* | Wedge / Viral | **High** — New tokenized read-only endpoint with 14-day expiry, price redaction, access logging, and optional receiving scan UI. Must not precede counsel review and paid picker validation. | Activates the two-license-per-transfer viral loop so every wholesale customer introduces NeuroCann to their retail buyers organically. | `>= 3` new inbound demo requests or claimed buyer licenses originating from `/r/:token` within 90 days of launch; 0 unintended price disclosures. | `src/manifest/`, `netlify/functions/`, `docs/briefs/free-tier-plg-funnels.md` |
| **3.4** | **Compliance Adapter Abstraction & GrowerIQ / BioTrack Evaluation** *(Gated on MO Phase A customer pull)* | Wedge / Strategic | **High** — Refactor T3-specific sync/reconcile interfaces behind a provider boundary so Missouri customers transitioning to GrowerIQ (and BioTrack states) have a clear continuity path. | Protects Missouri retention (Proper + new MO accounts) through May 2027 and opens non-Metrc states to the same land-and-expand wedge. | Adapter interface isolated with zero regression on existing Metrc tests (`npm test`); go/no-go decision on GrowerIQ connector backed by `>= 3` committed MO facilities. | `netlify/functions/utils/t3.ts`, `netlify/functions/utils/metrcSync.ts`, `src/manifest/lib/reconcile.ts`, `docs/ROADMAP.md` |
| **3.5** | **First Quarterly Anonymized Operational Benchmark Report** *(Density-gated: publish only cells with `N >= 5` contributing facilities)* | Content / Authority | **Medium** — Read-only aggregate SQL queries over opt-in `manifest_sessions` and `metric_snapshots`, published as a Deep Dive with citable tables. | Earns operator-to-operator forwarding, press/newsletter citations, and authoritative inclusion in LLM responses. | Published only once `N >= 5` threshold is met; `>= 10` operator forwards/replies or inbound demo mentions referencing the benchmark. | `netlify/functions/utils/manifestAnalytics.ts`, `netlify/functions/utils/metrics.ts`, `src/content/blog/` |

---

## Weekly Solo-Founder Operating Cadence & North-Star Metrics

To keep growth predictable without turning Will into a full-time marketer, run the entire system through one weekly scorecard exposed by `growth` MCP (`pipeline_summary` + extended metrics):

| Funnel Layer | Weekly Metric | Where It Lives | Target Direction / Gate |
| --- | --- | --- | --- |
| **Agent / AEO Discovery** | Anonymous `/mcp` tool calls + `/tools/*` interactive runs | `mcp_public_usage` + public analytics | Steady week-over-week growth; `>= 50`/wk within 30d of directory approval |
| **Wedge Activation** | Weekly active licenses on `/manifest` (non-sample) + median pick time + issues caught | Neon `manifest_sessions` / `metric_snapshots` → `growth/` milestones | `>= 10` weekly active licenses in Q1 of public launch; median repeat non-scan time `< 5 min` |
| **Outbound Signal Quality** | High-signal orgs discovered → drafts approved → positive replies | `growth/` `prospect_signals` + `outreach_drafts` | `>= 12%` reply rate; `< 1%` bounce; Will spends `< 15 min/day` on approvals |
| **Pipeline Conversion** | Demo requests booked (`source` attributed: MCP, blog, tool, manifest, outbound) → trials → paid facilities | `growth/` `demo_requests` + `organizations` | Every inbound demo enriched & replied to within 1 business day; `>= 25%` manifest-to-platform expansion rate |
| **Editorial Compounding** | Floor Notes / Deep Dives published + demo messages citing a post or calculator | `src/content/blog/` + `demo_requests.message` | 12 posts/quarter (9 Floor Notes, 3 Deep Dives) with zero claims drift |

### Explicit Non-Goals (What Not to Build Yet)

- **No autonomous unapproved cold sending.** One sloppy AI email in a small state market burns reputation across an entire network of operators.
- **No paid ad campaigns (Google/Meta/LinkedIn).** Cannabis ad restrictions, tiny B2B search volume, and lack of a pricing page make paid acquisition negative ROI right now.
- **No generic SEO blog mills or programmatic city pages.** Every public page must hold real math, real regulatory facts, or real floor learnings.
- **No unvalidated benchmark promises or unshipped compliance claims.** Never claim live GrowerIQ sync, BioTrack sync, or Metrc harvest/package write-back until those ship.
- **No separate third-party sales automation stack (Apollo/Outreach/HubSpot).** `growth/` + Attio + SendGrid + Claude MCP already cover the entire loop with full control and near-zero fixed overhead.
