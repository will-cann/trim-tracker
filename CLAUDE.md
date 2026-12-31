# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Trim Tracker (branded "NeuroCann" in the UI) is a cannabis cultivation and operations management platform. It started as a trim tracking tool and has grown into a full-facility management app covering plant lifecycle, harvests, trim sessions, packaging, extraction, and task management — all driven by an AI conversational interface.

**Stack:**
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS
- **Backend:** Netlify Functions (serverless, in `netlify/functions/`)
- **Database:** Neon PostgreSQL (via `@neondatabase/serverless`)
- **Auth:** Auth0 (with dev bypass mode via `VITE_DEV_BYPASS_AUTH=true` / `DEV_BYPASS_AUTH=true`)
- **AI:** Anthropic Claude API (server-side, in `ai-parse.ts` function)
- **Voice:** Deepgram for speech-to-text
- **Deployment:** Netlify

## Development Commands

```bash
npm run dev          # Start Vite dev server
npm run build        # TypeScript check + Vite production build
npm run lint         # ESLint
npm run test         # Vitest (single run)
npm run test:watch   # Vitest (watch mode)
npm run preview      # Preview production build
```

### Database Migrations

Dev and prod use separate Neon branches. Local `.env` `DATABASE_URL` points at the `dev` branch; prod credentials live only in Netlify env vars and must never be pasted into `.env`.

```bash
# Against the dev branch (default — reads .env)
node scripts/run-migration.mjs migrations/<filename>.sql

# Against prod — requires .env.production.local (gitignored) with the prod DATABASE_URL.
# Prints the resolved host and waits 5 seconds before executing so a mistake is recoverable.
node scripts/run-migration.mjs --prod migrations/<filename>.sql
```

Rule: prod connection strings never live in `.env`. Create `.env.production.local`, run the migration, clear the file.

### AI Eval Suite (Python, in `tests/eval/`)

```bash
cd tests/eval && python -m pytest   # Run AI intent classification and entity extraction evals
```

## Architecture

### Frontend (`src/`)

Single-page app with view-based navigation (no router). `App.tsx` manages all top-level state and passes it down. Views are selected via `currentView` state (`ViewType`).

**Key views:** `ai` (AIHome — conversational interface), `dashboard` (trim sessions), `harvests`, `harvest-day` (live weighing cockpit), `plant-map`, `packages`, `reports`, `tasks`, `settings`

**Sidebar by role:** `shared/workspace.ts` holds the navigation rules, `src/lib/workspace.ts` the icons, labels and prompts. `shared/rbac/navForRole.ts` (re-exported by `src/lib/navForRole.ts`) filters by the signed-in role and departments. Directors and admins see everything; a cultivation-only technician gets the short grow-floor rail (Log issue, Plants, Tasks, Harvest day). Locally, `VITE_DEV_BYPASS_ROLE` / `VITE_DEV_BYPASS_DEPARTMENTS` try it as another role.

**Personal workspace:** Sign-in opens AI Home with one recommended workspace. `home` is a one-click shortcut, not a redirect. Settings deep links and reloading a member’s tab still work. `OnboardingWizard` is an optional editor opened only from Change or Settings → Profile. `manage-profile` stores `users.work_preferences` (migration 077): null for new members, `"skipped"` for existing members or explicit skips, or `{ focus, home }`. An absent field means the migration hasn't run. `inferWorkspace` uses departments, title and current work. Skipped accounts can see a confident suggestion without saving it or reordering their sidebar. Focus never grants permissions: recheck access and feature flags when computing shortcuts.

**AI chat flow:** `AIHome` → `useAIChat` hook → calls `apiService.aiChat()` → Netlify Function `ai-parse` → Claude API. The AI returns `ProposedAction[]` which are previewed to the user, then executed via `actionExecutor.ts` calling the appropriate API endpoints.

**Voice modes:**
- **Action mode:** Speech transcribed → injected into AIHome text input for AI processing
- **Ambient mode:** Speech transcribed → `ai-parse` extracts tasks automatically (silent, no chat UI)

**Services:**
- `apiService.ts` — All API calls to `/.netlify/functions/*`, with auth token injection
- `actionExecutor.ts` — Executes `ProposedAction` objects by calling the appropriate `apiService` methods
- `chatDb.ts` — IndexedDB (Dexie) for conversation history persistence

### Backend (`netlify/functions/`)

~57 serverless functions, each handling one operation. Shared utilities in `utils/`:
- `db.ts` — Neon SQL tagged template + lazy connection pool for transactions
- `auth.ts` — Auth0 JWT verification via `jose`, with dev bypass. Auto-provisions new users/companies on first login.
- `harvest.ts` — Shared harvest query helpers

All functions call `resolveContext(authHeader)` to get `{ userId, companyId, role }` and scope queries to `company_id`.

### Database

PostgreSQL on Neon. Multi-tenant via `company_id` on all tables. 24+ migrations in `migrations/` (numbered sequentially). Key domains: companies, users, trimmer_profiles, trim_sessions/entries/trimmers, harvests/allocations/waste, plant_batches/plants, rooms, strains, licenses, tags, packages, extraction_logs, human_tasks.

### Type System (`src/types/`)

- `definitions.ts` — All shared frontend types (entities, DTOs, enums, AI/chat types)
- `plantMap.ts` — Plant map module types (room layout, health events, hot-spot summary), room entities. Re-exports the contaminant catalog and planner from `shared/plantMap/`.

### Plant mapping (`src/components/PlantMap/`, `shared/plantMap/`)

The plant map has four views: cards (rooms), table (sortable by feed, flower length, stretch, cell), schedule/calendar, and **map** (`RoomLayoutView.tsx`). The map view is where bud rot gets mapped:

- **Grid:** `rooms.layout_rows/layout_cols` define benches × positions; `plants.position_row/position_col` (0-indexed, unique per live plant per room). Set via Settings → Rooms, the map's setup card, or `manage-room.ts`. `set-plant-positions.ts` places/swaps in one transaction; `plant-actions.ts` clears positions on room moves unless `placements` are passed.
- **Health events:** `plant_health_events` (migration 067) is the per-plant observation log — contaminant key, severity 1–5, note, and a snapshot of room + cell + flowering day. `plant-health-events.ts` (POST log / PATCH resolve / GET list) keeps `plants.contaminants` and `plant_health` in step. `plants.contaminants` stays the *current* state the AI's `find_plants` reads; the events table is history.
- **Hot spots:** `shared/plantMap/hotspots.ts` `scoreHotspots()` turns events into a per-cell 0–1 risk surface (severity × recency decay with a floor for active events, plus neighbour bleed). History survives harvests, so a wet corner shows up across cycles. `get-hotspots.ts` is the facility roll-up (per room, per strain incidence).
- **Move planner:** `shared/plantMap/movePlanner.ts` `planMoves()` → cull / isolate / relocate / inspect suggestions with destination cells (sibling rooms allowed), plus cells to leave empty at the next flip. Served by `get-room-layout.ts`; the UI applies moves directly or creates human tasks with `place_plants` / `destroy_plants` `onCompleteAction`s.
- **Cohort sorting:** `shared/plantMap/cohorts.ts` groups plants by feed (`strains.feed_profile`), flower length (`default_flowering_days`) and stretch (`stretch_trait`) and `proposeLayout()` fills benches row-major by cohort, skipping hot cells while there's room.
- **AI:** `plants` tool action `log_issue` → `log_plant_health_event`; read-only `find_hotspots` returns the roll-up plus a room's move plan. Both builders live in `netlify/functions/utils/plantMap.ts`. `create_room` / `update_room` take `layoutRows` / `layoutCols` ("Flower 1 has 4 benches of 8").
- **Grids from drawings:** Settings → Rooms → Import schematic posts a floor plan / sketch to `parse-room-schematic.ts` (Claude vision, model via `SCHEMATIC_PARSE_MODEL`), which proposes rooms with benches × positions; the operator edits and saves (existing names update, new ones create).
- **Table-granularity rooms (room sheets):** operators track flower rooms as *tables* (trays of 12–14 plants of one strain) and score bud rot per table on a 0.5 / 1 / 2 / 3 scale (early signs / needs QC / freeze tops / all to frozen; `ROT_SCORE_SCALE` in `shared/plantMap/roomSheet.ts` maps it onto severity 1–5 and back). `parseRoomWorkbook()` reads their workbook (a "room map" sheet of strain codes with counts underneath, a "health report" sheet of scores on the same layout; decks become sections, East/West become axis labels) client-side; `import-room-sheet.ts` sets the room grid + `rooms.layout_meta`, replaces `room_tables` (migration 069), and replaces that day's `source='sheet'` events (`rot_score` column). The map renders these rooms with `TableRoomMap` (one tile per table tinted by score, hover card, room/table panel; the planner, cohort tools and plant overlays don't apply); "Score this table" posts a cell-level event (`plant-health-events` with roomId/row/col and no plant ids). The move planner only works on individually placed plants. Table scores have no plant to end them, so `utils/tableScores.ts` owns their lifecycle: a newer import resolves the previous day's, `settleTableScoresForRooms` closes them once a room's plants are harvested/destroyed (called from `plant-actions` and after a Metrc sync), the nightly `cron-compute-metrics` closes any older than 90 days, and `tableRoomRollups` gives `get-plant-map` a table room's health from its scores so the cards view agrees with the map.
- **Photos on health events & mobile layout:** `plant_health_photos` (migration 075) hangs captures off events, so they work for plants and table cells alike; bytes live in `plant_health_photo_blobs` behind `utils/photoStore.ts` (the only reader/writer, so an object store can replace it). The client (`src/lib/imagePrep.ts`, shared with the picker's document upload) downsizes to ≤ 1600 px JPEG and renders the thumbnail, so no server-side image library is needed. `plant-health-photos.ts` (POST attaches one capture to every event id it's given, sharing one blob; DELETE) and `plant-health-photo.ts` (GET bytes) are separate because the latter has no Bearer token: `<img src>` can't carry one, so event payloads (`plant-health-events` GET, `get-room-layout`) carry HMAC-signed expiring URLs from `utils/photoUrls.ts` (`PHOTO_URL_SECRET`, derived from the DB URL when unset). UI: `PhotoPicker` + `PhotoSuggestionBanner` in `LogHealthEventModal` (event saved first, uploads after, failed uploads retry without re-logging), `PhotoStrip` / `PhotoLightbox` in `EventPhotos.tsx`. **Vision prefill:** `suggest-plant-health.ts` (Claude vision via `HEALTH_VISION_MODEL`, default `claude-sonnet-5-5`) proposes contaminant, severity/rotScore, confidence and a note from a downscaled photo; it never auto-logs. AI chat (`ai-parse.ts`, `useAIChat.ts`, `actionExecutor.ts`) also accepts an attached photo and uploads it onto any confirmed `log_plant_health_event` action. **Mobile layout (`< 768 px`, `?layout=phone|desktop` override via `usePlantMapLayout.ts`):** `RoomLayoutView` and `TableRoomMap` switch to `MobileBenchList` (or horizontally scrollable zoomable grid), move cell inspection / planner / log / sort into `BottomSheet`s, and provide a 3-screen `QuickLogSheet` (cell → camera + vision prefill → issue & save); `PlantMapDashboard` stacks cards/tables and collapses schedule/calendar to `MobileScheduleList`.
- **Quick "Log plant issue" (sidebar / AI home):** `LogPlantIssueFlow.tsx` is the one-tap entry from outside the map: a room picker (`getRooms`, grow-room types only, last-used room first) in front of the same `QuickLogSheet` (`onBack` returns to the room list), then a done screen with "Log another". It posts through the same `plant-health-events` / `plant-health-photos` endpoints; `App.tsx` mounts it and bumps the plant-map refresh on save. It is offered to anyone `canQuickLogPlantIssue` allows (cultivation department or director+).
- **Chat context:** `ai-parse` pushes only the open harvest pipeline, capped at 40, since Metrc-synced facilities mirror every closed harvest.

### SOPs (Operations → SOPs)

Department-agnostic SOP library with a drag-and-drop builder and AI import, separate from the older `process_templates` (which still drive extraction runs / the planner and stay reachable as the "Run templates" tab; legacy cultivation timelines show only while any exist). Contract in `shared/sop/`: `schema.ts` (`SopContent` = sections of `step | text | checklist | callout` blocks; `SopDepartment` reuses the `ReadDepartment` keys; `SECTION_KINDS`, `DETAIL_FIELDS` with cultivation/extraction packs, `PUBLISH_RULES` = title + a Purpose sentence + one titled step, `validateSopContent()` lenient normaliser used on every write and on AI output), `access.ts` (directors/admins everywhere incl. company-wide `department = null`; department managers only in their own departments; everyone else read-only), `types.ts` (wire DTOs), `text.ts` (plain-text render for "Tidy up with AI"). Schema: migration 077 — `sops` (draft in `draft_content`, `status` draft/published/archived, `content_updated_at > published_at` ⇒ unpublished edits), `sop_versions` (immutable publish snapshots), `process_templates.sop_id` bridge. API: `sops.ts` (GET list/detail, POST create, POST `?action=publish` → 422 with `problems`, PATCH incl. `linkTemplateIds`, DELETE = archive; 503 until 077 runs), `import-sop.ts` (PDF/image/pasted text via `utils/documentParse.ts`, modes `import | describe | tidy`, metered as `sop_import`, model `SOP_IMPORT_MODEL`; DOCX is refused with an "export as PDF" hint). UI in `src/components/SOPs/`: `SOPsDashboard` (list + Import / Describe / New), `SopBuilder` (dnd-kit: `BlockPalette` → `SopCanvas`, step details behind "+ Add detail" in `DetailsDrawer` / a `BottomSheet` under 900 px, debounced autosave that creates the row on first edit, Preview = `SopReader`), `ImportSopModal`; document reducer in `useSopDocument.ts`, styles in `sop-builder.css` (`sopb-`/`sopl-`/`sopr-`). `src/lib/documentBody.ts` (`fileToDocumentBody`) is shared with the manifest picker.

### User profile (Settings → Profile)

Auth0 stays the identity source (`sync-user` mirrors its name/email into `users` on every sign-in); what a person shows as inside the app lives in `users.display_name` / `users.title` and `user_avatars` (migration 076, one row per user, bytes in Postgres like plant health photos). `manage-profile.ts` (GET / PATCH; company rename needs director/admin via `utils/profile.canEditCompanyName`) serves it; `user-avatar.ts` serves picture bytes behind an HMAC-signed expiring URL from `utils/photoUrls.avatarUrl` (same secret as photos). `utils/avatarStore.ts` is the only reader/writer. The client resizes to ≤ 512 px / ~500 KB (`prepareAvatar` in `src/lib/imagePrep.ts`); `authContext` loads the profile after sign-in and layers display name / picture over Auth0's so the sidebar rail (`UserAvatar`, initials fallback) and anything reading `user.name` / `user.picture` follow. `ProfileSection.tsx` is the first Settings section and the default one.

### Bug reports ("Report a bug")

One-step feedback from anywhere: the `Report` button at the bottom of the sidebar rail (desktop and phone) opens `ReportBugModal` (what happened, what you expected, blocking / annoying / idea). Before it opens, `App.tsx` runs `src/lib/screenshot.ts` `captureScreenshot()` (html-to-image renders `document.body`, cropped to the visible viewport, ≤ 1600 px JPEG ~0.8, < 900 KB, 4 s timeout → `null`); the form shows the capture with an "Include screenshot" toggle (on by default) and lets the reporter swap in their own image (`prepareScreenshot` in `imagePrep.ts`). Nothing is blurred: the app has no password inputs (Auth0 hosts sign-in) and the reporter sees the preview first. `src/lib/bugReport.ts` silently attaches context: current view, URL, build (`VITE_APP_COMMIT`, defined in `vite.config.ts` from Netlify's `COMMIT_REF`), user agent, viewport, the last 20 console errors / unhandled rejections / failed API calls from the `src/lib/clientErrorLog.ts` ring buffer (installed once in `App.tsx`; `fetchWithAuth` records failures), and a small app-state snapshot (`setAppStateForReports`: selected ids only). The AI can also file one through the `report_bug` proposed action. Server: `report-bug.ts` (POST any member; GET/PATCH admin only) writes `bug_reports` + `bug_report_screenshots` (migration 078), emails `BUG_REPORT_NOTIFY_EMAIL` (default `will@neurocann.app`; empty string disables) through `sendBugReportEmail` with the screenshot attached, and records the notify outcome. `bug-report-screenshot.ts` serves bytes behind an HMAC-signed URL (`photoUrls.bugScreenshotUrl`, same secret as photos). Admins triage at Settings → Bug reports (`BugReportsSection`, deep link `/settings?section=bug-reports&report=<id>`). Rules in `utils/bugReports.ts`; wire contract in `shared/bugReports.ts`.

### Facility metrics (`metric_snapshots`, computed daily)

`netlify/functions/utils/metrics.ts` is the registry: each metric is a SQL query returning (dimension, value) rows for one company as of a snapshot date (windows are anchored on that date so backfills are honest). `cron-compute-metrics.ts` runs on the Netlify schedule in `netlify.toml` (daily, every company, no auth); `compute-metrics.ts` is the director-only POST behind "Recompute now" / `backfillDays`. They must stay separate functions because Netlify answers direct HTTP calls to a scheduled function with an empty 403. Each run writes one `metric_snapshots` row per company × metric × dimension × day (re-running a day replaces it) and a `metric_runs` row for observability. `get-metrics.ts` returns definitions, series, a latest-with-change summary (`summarizeLatest`) and recent runs; Reports → Facility metrics renders it; the AI reads it through the read-only `find_metrics` lookup. Add a metric by adding a definition and a computer in `utils/metrics.ts`; no schema change needed.

### Email / CRM

Supplier and contact email is handled via SendGrid. Outbound sends go through
`netlify/functions/send-supplier-email.ts`, which stubs to a no-op log when
`SENDGRID_API_KEY` is unset so local dev doesn't require SendGrid credentials.
Inbound replies hit `netlify/functions/receive-email.ts`, exposed behind SendGrid
Inbound Parse on `replies.neurocann.app` (`SENDGRID_INBOUND_DOMAIN`). Threads and
messages persist server-side in the `contact_threads` and `contact_messages`
tables, scoped by `company_id`. The AI composes drafts via the
`compose_supplier_email` proposed action, which renders an editable preview before
send. Inbound bodies are parsed by Claude into structured `vendor_products` rows
(pricing, availability) for the ordering module. SMS columns exist on the contact
schema but are not wired to a provider yet.

### Manifest picker (`src/manifest/`, `/manifest`)

Standalone pick-and-scan page (own Auth0 provider in `src/manifest/auth.tsx`; functions require a
Bearer token from a company that has a Metrc connection in Settings → Metrc or is listed in
`MANIFEST_COMPANY_IDS`, transfer submit needs director+) that loads an Apex pick list, scans Metrc
case tags, and emits T3 Autofill `.t3csv` transfer files. The pick list comes in as the Apex **invoice
PDF** (image-only; or a photo of it) read by Claude in `parse-pick-list.ts` and mapped to `PickLine[]` by
`lib/pickListPdf.ts` (final line prices pre-fill Review), or as the CSV export parsed client-side in
`lib/pickList.ts`; both readers share `utils/documentParse.ts` with `parse-invoice.ts`. A customer can also get its own Netlify
site from the same branch with a deploy-wide `T3_API_KEY`/`T3_MODE`/allowlist (`docs/manifest-t3.md`).
With Metrc credentials it also talks to metrc.com through the T3 API (`netlify/functions/t3-*.ts`,
client in `utils/t3.ts`): `lib/reconcile.ts` checks each scanned case's Metrc contents (item,
qty, parent lot, lab state) against the pick list and attached invoice, and
`t3-create-transfer` validates/submits the transfer. The connection's mode (`read-only` default,
`sandbox`, `live`; `T3_MODE` for a deploy key) decides whether submit is allowed. Wire types live in
`shared/manifest/t3.ts`; setup in `docs/manifest-t3.md`. `ConnectMetrcGate` wraps the app: a company
with no Metrc credentials sees a connect screen instead of the pick list, where a director signs in
with the facility's Metrc login (`mintKeyFromMetrcLogin` has T3 register it under NeuroCann's T3+ org
via `T3_REGISTRATION_SECRET` and mint the key) or pastes a T3 key. Pickers work by lot, so every line leads with the lot's last 7 digits (`LotDigits`), and
**Scan any case** (`ScanAnySheet`, `lib/scanFirst.ts`) matches a scanned tag to a line via Apex's
recorded tags (full-tag ranges expanded by `expandTagRanges`; the `(#143967-143980)` case pools Apex
prints after the lot kept as `recordedRanges` and matched on trailing digits by `lib/recorded.ts`) or
Metrc's parent lot. Lists sort to a
per-device vault walk (`lib/vaultOrder.ts`, Settings → Vault walk order).

### Metrc sync and self-serve connections

A company's Metrc credentials come from `utils/metrcConnections.ts` →
`resolveMetrcCredentials(companyId, { userId?, forMutation? })`: first its own connection (`metrc_connections`, migration
070 — a T3 secret key a director pasted into Settings → Metrc, or that T3 minted from the Metrc
login they typed there (`POST /v2/auth/register` under our org with `T3_REGISTRATION_SECRET`, falling
back to `/v2/auth/secretkey`), verified against T3 then stored AES-256-GCM encrypted under
`METRC_CONNECTION_KEY`; handler `metrc-connection.ts`, UI `MetrcConnectionSection.tsx`), else the deploy's `T3_API_KEY`/`T3_MODE` for a company in
`MANIFEST_COMPANY_IDS` (the per-customer-site model). Since migration 074 a company can hold one
`scope='company'` row (the read sync) plus one `scope='user'` row per Metrc Writer (their own Metrc
login, `t3_seat_registered` when T3 minted it under our org); with `forMutation` the writer's personal
row wins, so Metrc's audit trail names them. Writes go through `utils/metrcAuthz.authorizeMetrcMutation`
and the sync only runs when `isMetrcSyncBillable` says someone pays for the T3+ seat (see "Billing & AI credits"). `utils/t3.ts` reads credentials from an
`AsyncLocalStorage`: handlers wrap T3 calls in `withT3(creds, …)`; `authorizeManifestRequest`
returns them as `auth.t3`. `cron-metrc-sync` (every 15 min) loops over `syncCompanyIds()` (active
connections + the single allowlisted env company), queues a `metrc_sync_runs` row per company and
POSTs its id to `metrc-sync-background` (Netlify background function, 15-min limit), which resolves
that run's company via `syncGate(companyId)` and pulls items, strains, locations, packages, plant
batches, harvests and plants per licence through `utils/t3.ts` and upserts them.
Pure mapping and conflict rules live in `utils/metrcSync.ts` (tested without I/O), batched SQL in
`utils/metrcSyncStore.ts`, orchestration in `utils/metrcSyncRunner.ts`. Metrc-owned columns are
named explicitly in the upserts; NeuroCann-owned data (notes, contaminants, harvest links, trim
data) is never touched, and rows are never deleted. Per-list cursors (`metrc_sync_state`) only
advance on a clean pull. Settings → Metrc shows the connection card and, once the company can
sync, the sync panel (`metrc-sync-status`, `metrc-sync-start`) with runs and Sync now / Dry run
for directors. Design: `docs/briefs/t3-metrc-sync-brief.md`;
operations: `docs/metrc-sync.md`.

### Billing & AI credits (self-serve workspaces)

Design: `docs/briefs/self-serve-billing-brief.md`; operations (Stripe catalog, webhook, shadow → enforce
runbook, Polypay notes): `docs/billing.md`. Three levers: a 14-day cardless trial with 500 starter credits, the
$50/mo workspace (1,000 included AI credits/month, unlimited free floor users), $20/mo **Metrc Writer seats** per
named user who mutates Metrc, and prepaid credit packs. Money is integer cents; credits are integer
**microcredits** (1 credit = 1,000 µcr; $1 retail = 100 credits).

- **Contracts:** `shared/billing/plans.ts` (catalog, `RESERVE_CEILINGS`, placeholder `MODEL_RATES`, credit math:
  `microcreditsForUsd = max(100, ceil(usd × 3 × 100_000))`) and `shared/billing/types.ts` (`BillingStatus`,
  `BillingErrorBody`, `NormalizedBillingEvent`, …). Change a contract there, not in a consumer.
- **Schema:** migrations 072 (`billing_accounts`, `billing_invoices`, `payment_webhook_events`; backfills every
  existing company as `billing_mode='grandfathered'` so nobody is paywalled), 073 (`ai_credit_grants`,
  `ai_credit_ledger`), 074 (`users.metrc_write_seat / license_scope / can_view_financials`, the same on
  `trimmer_profiles`, `metrc_connections.scope / user_id / t3_seat_registered`). `utils/billingStore.ts` is the only
  SQL for the billing tables; reads return null/[] on 42P01/42703 so a deploy ahead of the migrations means "no billing".
- **Shadow mode** (`utils/aiCredits.isShadowMode`, the one rule): enforcement is off unless
  `BILLING_SHADOW_MODE=false`, and with `DEV_BYPASS_AUTH=true` also `DEV_ENFORCE_BILLING=true`. Grandfathered /
  enterprise_manual / internal accounts and companies with no `billing_accounts` row are never refused but are
  still metered. In shadow every gate logs what it would have refused (`[billing] shadow: would refuse …`).
- **Rules layer** `utils/billing.ts` (WS-C): `ensureBillingAccount` (trial row + 500 starter credits at creation,
  key `trial:<companyId>`), `ensureIncludedCredits` (idempotent top-up: missing starter credits for a trial, and the
  `ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS` allowance per UTC month for grandfathered / enterprise / internal rows,
  key `ent:<companyId>:<YYYY-MM>`; run at provisioning, by the daily cron and on every `billing-status` read, so it is
  also the backfill), `assertWorkspaceActive` (trialing/active/past_due-in-grace pass; trial_expired / unpaid /
  canceled refuse writes with a 402 `BillingErrorBody`), `getBillingStatus` (provisions the trial row through
  `deps.provisionAccount` when a company has none — since 072 that only means sign-in provisioning is still in
  flight — and returns null, which `billing-status` answers as 503 `provisioning: true`, rather than ever describing a
  missing row as grandfathered/enterprise), `applyBillingEvent` (exactly-once via
  `payment_webhook_events`; `invoice_paid` grants the month's included credits keyed `inv:<invoiceId>`),
  `expireTrials`. Payment providers sit behind `utils/payments/` (`stripe.ts`, `mock.ts`; `getBillingProvider()`
  picks `BILLING_PROVIDER`, else Stripe when `STRIPE_SECRET_KEY` is set, else mock). Handlers: `billing-status`
  (any role), `billing-checkout`, `billing-portal`, `billing-invoices`, `billing-credits`, `billing-metrc-seats`
  (director+), `stripe-webhook`.
- **Credit ledger** `utils/aiCredits.ts` + `aiCreditsStore.ts` (WS-B): `withAiCredits(reserve → run → settle in
  finally)`. Reserve rows carry `delta = −ceiling`; settle/release rows `delta = reserved − actual` so a pair nets
  to `−actual`; grants are consumed FIFO (trial → monthly → top-up) on settle in shadow mode too, so the displayed
  balance tracks usage; shadow only means a call is never refused and holds no balance while it runs. Fail-open: tables missing → one warning and an unpersisted shadow reservation;
  any other DB failure → `captureError` and the call continues. One log line per call:
  `[ai-credits] settle workflow=… shadow=… reserved=… charged=… balance=… model=… tokens=in/out/cr/cw`. All nine
  AI workflows (`ai_chat`, the document/menu parsers, `product_match`, `report_generate`, `voice_stt`) are wrapped;
  refusals are HTTP 402 `BillingErrorBody` on every endpoint including streaming chat, except
  `parse-inbound-menu` which marks the message `parsed_as.status='skipped_no_credits'` and returns 200.
- **Metrc seats** `utils/metrcAuthz.ts` (WS-D): `authorizeMetrcMutation(ctx, action, license)` checks workspace →
  role/department → paid seat (`users.metrc_write_seat`) → personal `scope='user'` connection → T3 permission and
  returns the credentials the write must use (the writer's own key). `isMetrcSyncBillable` decides whether the
  15-minute mirror runs (paid seat / BYO key / deploy key / grandfathered / shadow). `canRegisterMetrcLogin` keeps a
  trial from drawing down NeuroCann's T3+ seat pool. The paid seat is toggled only through `billing-metrc-seats`.
- **Provisioning & cron** (WS-G): `auth.ts` gives a brand-new company a trialing row via
  `provisionTrialForNewCompany` (starter credits withheld only for a disposable email domain;
  `BILLING_DISPOSABLE_DOMAINS` extends the list) and copies `license_scope` / `can_view_financials` from the invite profile to `users` on
  acceptance; `AuthenticatedContext` carries `licenseScope` / `canViewFinancials` / `metrcWriteSeat` post-074.
  `cron-compute-metrics` also reaps stale reservations, expires lapsed grants and reconciles cached balances;
  `cron-billing-daily` (06:15 UTC) runs `runBillingDaily` (trial expiry, day-7/12/14 reminders, auto-reload,
  annual plans' monthly grants, `ensureIncludedCredits` for every account). `sync-user` records the pricing page's plan choice on the billing row and returns
  `billingSummary`. MCP facility tools run `assertWorkspaceActive` and return the `BillingErrorBody` as a tool error.
- **Frontend** (WS-F): `/pricing` (`PricingPage`), `BillingContext` (status + the `neurocann:billing-error` window
  event that `fetchWithAuth` dispatches on any 402; re-reads the status on `neurocann:ai-usage`, which `apiService`
  fires once a metered AI call has settled, and on tab focus at most every 30 s — no polling; a `billing-status` 503
  `provisioning: true` from a just-created company is retried twice before it counts as an error), Settings → Billing (`BillingSection`; deep link
  `/settings?section=billing`, which `authContext` carries through the Auth0 callback), `TrialBanner`,
  `LowCreditPill` / `CreditTopUpCard` on the AI surfaces.

### LLM Plugin (MCP server)

`netlify/functions/mcp.ts` is a distribution channel: it exposes NeuroCann inside ChatGPT,
claude.ai, Claude Code and Cursor over MCP Streamable HTTP at `/mcp` (stateless JSON-RPC,
no sessions/SSE). Auth is mixed-mode (`utils/apiKeys.ts`): anonymous callers can run the
database-free public tools in `utils/mcpPublicTools.ts` (product info, demand-backward
extraction planner, dry-weight estimator — the top of the funnel); facility tools need an
Auth0 OAuth token minted for `MCP_RESOURCE` (ChatGPT/claude.ai sign-in, scopes
`read:facility` / `write:tasks`) or a `nck_...` API key (`api_keys` table, SHA-256 hashed).
Gated tools called anonymously return `_meta["mcp/www_authenticate"]` so ChatGPT shows its
link-account UI; every tool advertises `securitySchemes` and annotations. OAuth discovery is
`oauth-protected-resource.ts` at `/.well-known/oauth-protected-resource`. Tools live in
`utils/mcpTools.ts` (`run_report` reuses the `reportCompiler` allowlist read-only). Public
tools also render as an inline card in MCP Apps hosts (ChatGPT, claude.ai): the HTML
resource and its `ui://` URI live in `utils/mcpWidgets.ts`, served via `resources/read`
and linked from tool `_meta.ui.resourceUri` — keep `structuredContent` changes additive.
Keys are managed via `manage-api-keys.ts` and Settings → LLM Plugin. Auth0 setup and the
ChatGPT Apps Directory submission checklist are in `docs/llm-plugin.md`.

### Growth server (`growth/`)

A separate package and deploy, not part of the Netlify app: NeuroCann's own prospect CRM. Node + Hono + Graphile Worker on Railway Postgres, with no UI (MCP at `/mcp` plus the `growth` CLI). The public `/demo` page (`src/components/public/DemoRequestPage.tsx`) posts to `/api/growth/v1/demo-requests`. `netlify.toml` proxies that to `growth.neurocann.app`, and `vite.config.ts` proxies it to `localhost:8787` in dev. The server stores the lead, emails the team and the prospect, enriches the company (Claude web research plus state license registries), and pushes to Attio. Prospect data never goes in the product database. It has its own `package.json`, migrations (`growth/migrations/`, applied on boot) and Postgres-backed vitest suite; the root vitest excludes `growth/**`. See `growth/README.md`.

### Shared types (`shared/`)

Dependency-free TypeScript (types, `as const` data, pure functions) imported by relative path from both `src/` and `growth/`, e.g. `shared/growth/demoRequest.ts` is the demo-request wire contract. Change a contract here, not in either consumer. Rules are in `shared/README.md`.

### AI System

The `ai-parse` function sends conversation + context to Claude with a detailed system prompt covering all application domains. The AI returns structured `ProposedAction` objects. The system prompt lives inline in `netlify/functions/ai-parse.ts` and covers:
- All automated action types (trim, harvest, plant map, packages, extraction, tags, etc.)
- Human task creation for physical operations that can't be automated
- Hybrid tasks with `onCompleteAction` for physical-then-digital workflows
- Harvest Day voice weighing protocol
- Extraction pipeline vocabulary (fresh frozen → bubble hash → rosin → carts)

## Key Patterns

- **Multi-tenancy:** Every DB query must filter by `company_id` from auth context
- **Read scoping & financial redaction:** `shared/rbac/readMatrix.ts` (department → entity matrix, `FINANCIAL_FIELDS`, `redactFinancials`) + `utils/readScope.ts` (`requireRead`, `loadReadScope`, licence filter) on the synced-data `get-*` endpoints. Users with zero departments keep full read until `RBAC_STRICT_READS=true`.
- **Billing gates are shadow by default:** meter and log, never refuse, until `BILLING_SHADOW_MODE=false` (see "Billing & AI credits")
- **Action preview → confirm → execute:** AI proposes actions, user confirms, `actionExecutor.ts` runs them
- **Dev auth bypass:** Set `VITE_DEV_BYPASS_AUTH=true` (frontend) and `DEV_BYPASS_AUTH=true` (backend) to skip Auth0 and use seed admin user
- **Status workflows:** Trim entries: `upcoming` → `active` → `submitted`. Harvests: `planning` → `active` → `submitted` → `drying` → `ready` → `completed`
