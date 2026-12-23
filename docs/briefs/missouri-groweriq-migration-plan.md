# Missouri GrowerIQ Migration & Compliance Adapter Architecture Plan

**Status:** Discovery & architecture brief (2026-12-19). Docs-only; no production code changes in this PR.  
**Trigger:** On December 14, 2026, Missouri's Division of Cannabis Regulation (DCR) awarded its state seed-to-sale tracking contract to **GrowerIQ**, replacing Metrc. Target go-live is **January 1, 2027**, with an estimated **120-day transition window through May 1, 2027**. Missouri is the first US state on GrowerIQ, and Track & Trace Tools (T3) has announced plans to extend support to GrowerIQ.  
**Primary impacted customer:** Proper Brands (`proper.neurocann.app`, Missouri licences `CUL000030`, `MAN000043`, `MAN000020`).  
**Non-negotiable constraint:** Existing Metrc states (Maryland/Holland, Colorado, Michigan, California, etc.) and Proper Brands' active Metrc picking operations during the transition window must remain completely intact.

---

## Table of Contents

1. [Complete Touchpoint Inventory](#1-complete-touchpoint-inventory)
2. [Impact Analysis](#2-impact-analysis)
3. [Adapter Architecture](#3-adapter-architecture)
4. [Open Questions & Action Checklist](#4-open-questions--action-checklist)

---

## 1. Complete Touchpoint Inventory

Every file, function, schema object, environment variable, and document in `will-cann/trim-tracker` that depends on Metrc, T3, `.t3csv`, Missouri license routing, `1A4…` tag format, or manifest picker telemetry.

### 1.1 Shared Wire Contracts (`shared/manifest/`)

| File | Symbols / Exports | Metrc / T3 Coupling |
|---|---|---|
| `shared/manifest/t3.ts` | `T3Mode`, `T3License`, `T3Status`, `T3PackageState`, `T3PackageFacts`, `T3VerifyRequest`, `T3VerifyResponse`, `T3TransferHeader`, `T3Transporter`, `T3TransferPackage`, `T3TransferRequest`, `T3ResolvedTransfer`, `T3TransferResponse`, `T3ErrorResponse` | Uses numeric IDs (`packageId?: number`, `recipient.id: number`, `transporter.id: number`, `transferType.id: number`, `transferId: number \| null`) matching Metrc/T3. Exposes T3-specific subscription fields (`hasT3plus`, `subscriptionTier`, `apiAccessLevel`). |
| `shared/manifest/metrcConnection.ts` | `MetrcConnectionSource`, `MetrcConnectionState`, `MetrcConnectionDetails`, `MetrcConnectionStatus`, `MetrcLogin`, `MetrcConnectRequest`, `MetrcConnectionPatch`, `MetrcConnectionResponse` | Assumes T3 secret key (`apiKey`) or Metrc login (`metrcLogin` with Colorado `email` / Michigan `otpSeed`). Ties `connection` metadata to `hasT3plus`, `subscriptionTier`, `apiAccessLevel`, `hostname`. |
| `shared/manifest/metrcHosts.ts` | `METRC_HOSTS`, `METRC_HOST_RE`, `isMetrcHost()`, `hostNeedsEmail()`, `hostNeedsOtpSeed()`, `metrcLoginProblem()` | Hardcodes `METRC_HOST_RE = /^([a-z0-9-]+\.)*metrc\.com$/i` and the 22-state `METRC_HOSTS` list (including `mo.metrc.com`). Rejects any non-`metrc.com` host on both client and server. |
| `shared/manifest/metrcSync.ts` | `MetrcSyncList`, `MetrcSyncRunStatus`, `MetrcSyncListCounts`, `MetrcSyncCounts`, `MetrcSyncError`, `MetrcSyncConflict`, `MetrcSyncReport`, `MetrcSyncRun`, `MetrcSyncListState`, `MetrcSyncStatus`, `MetrcSyncStartRequest`, `MetrcSyncStartResponse` | `MetrcSyncList` enumerates the 13 Metrc/T3 REST collection paths (`items`, `strains`, `locations`, `packages/active\|intransit\|inactive`, `plantbatches/active\|inactive`, `harvests/active\|inactive`, `plants/vegetative\|flowering\|inactive`). |
| `shared/manifest/pickListDocument.ts` | `PickListDocLine`, `PickListDocument` | Documents `lotTag` as a 24-character `1A4…` Metrc tag and `metrcTags: string[]` as full Metrc tags or Apex suffix ranges (`(#143967-143980)`). |
| `shared/manifest/telemetry.ts` | `ManifestSourceKind`, `ManifestDeviceLayout`, `ManifestSessionStatus`, `ManifestEventType`, `MANIFEST_ISSUE_CATALOG`, `ManifestIssueKey`, `ManifestSessionSnapshot`, `ManifestAnalyticsResponse`, `higherSessionStatus()`, `mergeIssueCounts()`, `totalIssueCount()`, `reconciliationIssueCount()`, `computeMedian()`, `MANIFEST_SESSION_HEADER`, `isUuid()` | Event types include `t3csv_exported`, `t3csv_copied`, `t3_status_checked`; issue keys include `blocked_in_metrc` and labels referencing Metrc; snapshot fields include `metrcChecksCount`, `metrcPackagesChecked`, `metrcPackagesClean`. No `provider` / `complianceSystem` dimension yet. |

### 1.2 Manifest Picker Frontend (`src/manifest/`)

#### Types, Entry Points, Auth & Storage

| File | Symbols / Exports | Metrc / T3 Coupling |
|---|---|---|
| `manifest.html`, `vite.config.ts` | MPA entry `/manifest` → `manifest.html` → `src/manifest/main.tsx` | Standalone bundle for `/manifest`; no Metrc coupling in build config itself. |
| `src/manifest/main.tsx` | Root render tree | Wraps `<App />` in `<ManifestAuthProvider>` and `<ConnectMetrcGate>`, blocking picker access until a Metrc/T3 connection exists (fail-open on network errors). |
| `src/manifest/auth.tsx` | `ManifestAuthProvider`, `Auth0Bridge`, `DevBypassBridge` | Auth0 SPA bridge for `/manifest`; copy says "Scanning, invoice reading and Metrc checks need a NeuroCann account." |
| `src/manifest/lib/authToken.ts`, `src/manifest/lib/authContext.ts` | `setTokenProvider()`, `setActiveManifestSessionId()`, `authHeaders()`, `DEPLOY_NAME`, `useManifestAuth()` | Provider-agnostic Bearer token + `x-manifest-session-id` header injector; `DEPLOY_NAME` reads `VITE_MANIFEST_DEPLOY_NAME`. |
| `src/manifest/types.ts` | `PickLine`, `TagSuffixRange`, `ScanSource`, `Scan`, `DestinationHeader`, `TransporterProfile`, `InvoiceLineRef`, `MetrcSnapshot`, `MetrcTransferRecord`, `OrderTelemetry`, `OrderState`, `PackageRow` | Embeds `T3Mode`, `T3PackageFacts`, `OrderState.metrc`, `OrderState.metrcTransfers`, `OrderTelemetry.metrcChecksCount`. |
| `src/manifest/lib/storage.ts` | `DEFAULT_LICENSES`, `loadOrder()`, `saveOrder()`, `loadTransporter()`, `saveTransporter()`, `loadLicenses()`, `saveLicenses()`, `loadEmail()`, `saveEmail()`, `loadLayoutPreference()`, `loadVaultWalk()` | Hardcodes `DEFAULT_LICENSES = { cultivation: 'CUL000030', manufacturing: 'MAN000043' }` (Proper Brands Missouri licences) in `localStorage` fallback. |
| `src/manifest/sample/proper4934.ts` | `SAMPLE_PICKLIST_NAME`, `SAMPLE_PICKLIST_CSV` | Real Proper Brands MO order (`Proper-4934` → Terrabis Springfield `DIS000104`) with Missouri `1A40C0300000…` Metrc tags and manifests `0002077929` / `0002077937`. |

#### Tag Parsing, Validation, License Routing & Scanning

| File | Symbols / Exports | Metrc / T3 Coupling |
|---|---|---|
| `src/manifest/lib/metrc.ts` | `TAG_PREFIX` (`'1A4'`), `TAG_HINT`, `normalizeTag()`, `isMetrcTag()`, `extractTags()`, `TAG_SUFFIX_LEN` (`7`), `shortTag()`, `splitTag()`, `parseUnitWeightG()`, `guessLicenseKind()` | Hardcodes `TAG_RE = /^1A4[0-9A-Z]{21}$/` and `/1A4[0-9A-Z]{21}/g` extraction. `guessLicenseKind()` maps Apex `productType`/`category`/`productName` onto `'cultivation'` vs `'manufacturing'` for Proper's MO two-licence split (`CUL000030` vs `MAN000043`). |
| `src/manifest/lib/order.ts` | `DEFAULT_ROUTE`, `TRANSFER_TYPES`, `licenseGroupKey()`, `originLicenseForLine()`, `createOrderState()`, `lineStatus()`, `tagIndex()`, `isNotATag()`, `scanFailureMessage()`, `addScan()`, `removeScan()`, `clearLine()`, `importRecordedTags()`, `buildPackageRows()`, `summarize()` | `DEFAULT_ROUTE` references Proper's trip plan; `TRANSFER_TYPES` hardcodes Metrc transfer type names (`Unaffiliated Transfer`, `Affiliated Transfer`, `Wholesale Manifest`); `addScan()` validates via `isMetrcTag()` and rejects Lucid Green QR codes with Metrc-specific instructions ("Scan the blue Metrc barcode on the side of the case"); `metrcGrossWeightG()` reads `state.metrc?.byTag[tag]`. |
| `src/manifest/lib/pickList.ts` | `parseQuantity()`, `expandTagRanges()`, `extractRecordedTags()`, `parsePickList()`, `invoiceNumberFromOrder()` | `COLS.metrcPackageId = 'metrc package id'`; `RANGE_RE` hardcodes `(1A4[0-9A-Z]{21}) … (1A4[0-9A-Z]{21}\|\d{1,11})`; calls `extractTags()` (`1A4…`) on `Batch ID`, `Metrc Package ID`, and `Note`. |
| `src/manifest/lib/pickListPdf.ts` | `PICKLIST_ACCEPT`, `pickLinesFromDocument()`, `parsePickListFile()` | Calls `extractRecordedTags()` and `parseSuffixRanges()` on `PickListDocLine.metrcTags`; warns when no `lotTag` was read for Metrc checks. |
| `src/manifest/lib/recorded.ts` | `parseSuffixRanges()`, `tagInSuffixRanges()`, `hasRecorded()`, `lineRecordsTag()`, `describeRanges()`, `describeRecorded()` | Matches trailing numeric suffix runs like `(#143967-143980)` against the end of scanned tags. Assumes tags end in a sequential decimal suffix (`/\d+$/`). |
| `src/manifest/lib/wedge.ts` | `routeScan()`, `firstOpenLine()`, `wedgeScan()`, `WEDGE_SUFFIX_KEYS`, `isEditableTarget()` | Normalizes via `normalizeTag()`, delegates validation to `addScan()`, and assumes scanner emits 24-char tags or Enter/Tab terminator. |
| `src/manifest/lib/lucidGreen.ts` | `parseLucidCode()` | Detects `lcdg.io` / `lucidgreen.io` QR URLs so mis-scans explain "scan the blue Metrc barcode" instead of generic "invalid tag". |
| `src/manifest/lib/vaultOrder.ts` | `VAULT_ORDER`, `DEFAULT_WALK`, `vaultStop()`, `vaultStopLabel()`, `normalizeWalk()`, `moveStop()`, `sortByVaultOrder()` | Proper Brands vault layout (Goodnight, Honeybee, Ratio, Proper, Daily Driver). Independent of Metrc/T3, though uses `parseUnitWeightG()` from `lib/metrc.ts`. |

#### `.t3csv` Export, Email, T3 Proxy Client & Reconciliation

| File | Symbols / Exports | Metrc / T3 Coupling |
|---|---|---|
| `src/manifest/lib/t3csv.ts` | `T3_COLUMN_COUNT` (`26`), `T3_CSV_MIME` (`'application/octet-stream'`), `formatMoney()`, `buildT3Files()`, `T3File` | **Tightly coupled to T3's Metrc "Create Transfer" Autofill CSV format.** Emits exact 3-row header (`destination in line.Destinations`, `destination.RecipientId`, `package.Id`, etc.), US `MM/DD/YYYY 12:01 AM` / `11:59 PM` timestamps, blank non-package cells on rows 2+, blank `IsLayover` checkbox, `Pounds`/`Grams` units, and `<invoice>_<license>_transfer.t3csv` filename (one file per origin licence). |
| `src/manifest/lib/download.ts` | `saveTextFile()`, `copyText()` | Uses `application/octet-stream` default MIME to preserve `.t3csv` extension on mobile/desktop save & Web Share. |
| `src/manifest/lib/email.ts` | `EMAIL_RE`, `sendManifestEmail()` | Sends `T3File[]` (`filename`, `content`) to `/.netlify/functions/send-manifest-email`. |
| `src/manifest/lib/t3api.ts` | `fetchT3Status()`, `fetchMetrcConnection()`, `connectMetrc()`, `verifyPackages()`, `createTransfer()`, `cachedT3Status()`, `MODE_LABEL` | Direct client for `t3-status`, `metrc-connection`, `t3-verify-packages`, and `t3-create-transfer`. |
| `src/manifest/lib/connectionGate.ts` | `decideGate()`, `T3_SECRET_KEY_URL`, `T3_DASHBOARD_URL` | Gate logic deciding `'open'` vs `'connect'` from `MetrcConnectionStatus`; hardcodes `trackandtrace.tools` URLs. |
| `src/manifest/lib/reconcile.ts` | `sizeGrams()`, `nameOverlap()`, `productCheck()`, `reconcilePackage()`, `reconcileOrder()` | Reconciles `T3PackageFacts` against `PickLine` and `InvoiceLineRef`: eligibility (`eligible`, `other_license`, `active_not_eligible`, `not_found`), parent lot (`sourcePackageLabels`), quantity/weight (2% tolerance), item name/size overlap, and Metrc lab states (`/^(TestPassed\|RetestPassed\|NotRequired\|ProcessValidated)$/i`). Suggests `licenseFixes` on `other_license`. |
| `src/manifest/lib/scanFirst.ts` | `matchRecorded()`, `matchByFacts()`, `queryLicenses()`, `factsForLicense()`, `mergeFacts()`, `describePackage()` | Routes scan-first cases offline via Apex recorded tags/ranges, else calls `t3-verify-packages` and matches via `T3PackageFacts.sourcePackageLabels` (lot) or `itemName`. |
| `src/manifest/lib/telemetry.ts` | `createSessionId()`, `inferSourceKind()`, `createOrderTelemetry()`, `ensureOrderTelemetry()`, `extractReconciliationIssues()`, `recordScanReject()`, `recordScanWarning()`, `recordMetrcCheck()`, `recordDeliveryOutcome()`, `buildSessionSnapshot()`, `sendManifestTelemetry()`, `flushOrderTelemetry()` | Tracks `metrcChecksCount`, `blocked_in_metrc`, `t3csv_exported`, `t3csv_copied`, and flushes snapshots to `/.netlify/functions/manifest-telemetry`. |

#### Manifest Picker UI Components (`src/manifest/components/`)

| File | Component / Exports | Metrc / T3 Coupling |
|---|---|---|
| `src/manifest/App.tsx` | `App` | Orchestrates order state, `licenses`, `onMetrcSnapshot`, `onTransferRecorded`, `onValidationResult`, `onExported` (`t3csv_exported`/`t3csv_copied`), `onEmailSent`. |
| `src/manifest/components/ConnectMetrcGate.tsx` | `ConnectMetrcGate`, `ConnectPanel` | Full-screen onboarding gate: "Connect your Metrc first", `METRC_HOSTS` selector, Colorado email / Michigan OTP seed inputs, T3 secret-key paste fallback, read-only/live mode selector. |
| `src/manifest/components/MetrcCard.tsx` | `MetrcCard` | Review screen card: "Metrc check", calls `verifyPackages()` per origin licence, renders reconciliation findings & `Use <license>` auto-fix buttons, calls `createTransfer(submit=false)` ("Validate in Metrc") and `createTransfer(submit=true)` ("Submit to Metrc" / sandbox). |
| `src/manifest/components/T3StatusCard.tsx` | `T3StatusCard` | Settings card: "Metrc via T3", displays `username`, `hostname`, T3+ subscription/tier/API access level, mode hint, and per-licence `canCreateTransfer` pills. |
| `src/manifest/components/ReviewScreen.tsx` | `ReviewScreen` | Calls `buildT3Files()`, displays origin licence selector (`CUL000030`/`MAN000043`), `TRANSFER_TYPES`, `.t3csv` Autofill warning notice, per-licence download/copy (`T3_CSV_MIME`), email export ("Metrc transfer files"), and embeds `<MetrcCard />`. |
| `src/manifest/components/SettingsScreen.tsx` | `SettingsScreen` | Origin licence inputs (Cultivation / Manufacturing), Transporter & driver fields ("Matches the fields on the Metrc manifest", placeholders `TRA000033`, `AGT000000`), and embeds `<T3StatusCard />`. |
| `src/manifest/components/LoadScreen.tsx` | `LoadScreen` | Subtitle "Apex pick list → scan → Metrc transfer"; sample order (`Proper-4934`) warning referencing Metrc rejection of already-shipped manifests. |
| `src/manifest/components/Scanner.tsx` | `Scanner` | ZXing camera scanner: **already enables `CODE_128`, `CODE_39`, `QR_CODE`, and `DATA_MATRIX`**, making it hardware-ready for 2D GrowerIQ barcodes. |
| `src/manifest/components/ScanSheet.tsx` | `ScanSheet` | Calls `extractTags()` and `isMetrcTag()`; auto-submits on `t.length >= 24 && isMetrcTag(t)`; placeholder `1A40C0300000B5…`. |
| `src/manifest/components/ScanAnySheet.tsx` | `ScanAnySheet` | Calls `isMetrcTag()`, `extractTags()`, `verifyPackages()`, `matchByFacts()`; auto-submits on `t.length >= 24 && isMetrcTag(t)`; Metrc-specific toast copy and placeholder `1A40C0300000B5…`. |
| `src/manifest/components/desktop/WedgeInput.tsx` | `WedgeInput` | Uncontrolled keyboard-wedge input; calls `extractTags()` and auto-submits on `t.length >= 24 && isMetrcTag(t)` in addition to Enter/Tab. |
| `src/manifest/components/desktop/DesktopLayout.tsx`, `ScanPane.tsx`, `LinesPane.tsx`, `PickListScreen.tsx`, `TagDigits.tsx` | Desktop & mobile pick views | `TagDigits` (`LotDigits`, `TagText`) splits tags using `TAG_SUFFIX_LEN = 7` via `splitTag()` from `lib/metrc.ts`. `DesktopLayout` passes `onMetrcSnapshot`/`onTransferRecorded`/`onExported`. |

### 1.3 Core Facility App Frontend (`src/`)

| File | Symbols / Exports | Metrc / T3 Coupling |
|---|---|---|
| `src/services/apiService.ts` | `getMetrcItems()`, `upsertMetrcItem()`, `getMetrcConnection()`, `connectMetrc()`, `updateMetrcConnection()`, `disconnectMetrc()`, `getMetrcSyncStatus()`, `startMetrcSync()`, `getManifestAnalytics()`, `upsertProductType()` (`metrcItemCategory`) | Calls `get-metrc-items`, `upsert-metrc-item`, `metrc-connection`, `metrc-sync-status`, `metrc-sync-start`, `get-manifest-analytics`. |
| `src/types/definitions.ts` | `MetrcItem`, `Package` (`metrcItemId`, `metrcSyncedAt`, `metrcId`, `metrcLicense`, `metrcLabState`, `isProductionBatch`, `isTradeSample`, `isDonation`, `sourceHarvestNames`, `sourcePackageLabels`), `CreatePackageDTO` (`metrcItemId`), `ProductType` (`metrcItemCategory`), `HarvestWasteType` | TypeScript entity models mirror Metrc column names directly. |
| `src/components/settings/MetrcConnectionSection.tsx` | `MetrcConnectionSection`, `ConnectForm`, `ConnectedCard` | Full Settings → Metrc UI: T3 login minting (`METRC_HOSTS`, CO email, MI OTP seed) and T3 secret-key paste, mode switcher (`read-only`/`live`/`sandbox`), per-licence sync checkboxes, verify/pause/replace/disconnect. |
| `src/components/settings/MetrcSyncSection.tsx` | `MetrcSyncSection` | Settings → Metrc Sync panel: displays synced counts (`packages`, `plants`, `plantBatches`, `harvests`, `items`, `strains`, `rooms`), 13-list `LIST_ORDER` matrix, per-licence cursor matrix, dry-run conflict table, Sync now / Dry run buttons. |
| `src/components/settings/SettingsPanel.tsx`, `SettingsNav.tsx` | `SettingsPanel`, `SettingsSection = '… \| metrc-sync'` | Wires `MetrcConnectionSection` and `MetrcSyncSection` under Settings → **Metrc**. |
| `src/components/settings/TagSection.tsx`, `ProductTypeSection.tsx` | `TagSection`, `ProductTypeSection` | `TagSection` labels upload mode "Metrc / CSV"; `ProductTypeSection` tooltip says "Cannabis product (METRC tracked)". |
| `src/components/Packages/PackageCard.tsx`, `PackageDetailModal.tsx`, `CreatePackageModal.tsx`, `PackageDashboard.tsx`, `packageConstants.ts` | Package views & `itemDisplayName()` | `PackageCard` and `PackageDetailModal` check `pkg.metrcId != null` to display the `Metrc` cloud badge and lock compliance-owned fields (`status`, `location`, `labTestingState`, `itemName`); `CreatePackageModal` loads `getMetrcItems()` into a "METRC Compliance" collapsible section; `itemDisplayName()` strips Metrc `M00001350209: ` prefixes. |
| `src/components/Reports/ManifestOutcomes.tsx`, `ReportsDashboard.tsx`, `FacilityOverview.tsx`, `format.ts` | `ManifestOutcomes`, `buildManifestOutcomesCsv()` | Labels delivery channels (`metrc_submit`, `metrc_validate`, `t3csv_export`), events (`packages_verified`, `t3_status_checked`, `t3csv_exported`), CSV column `Metrc Checks`, and `manifest.transfers_submitted_30d` metric. |
| `src/components/Sidebar.tsx` | `SHOW_MANIFEST_PICKER` | Shows `/manifest` sidebar link when `VITE_MANIFEST_DEPLOY_NAME` is set. |
| `src/components/LandingPage.tsx`, `DemoRequestPage.tsx`, `src/contexts/AmbientContext.tsx` | Marketing & voice vocabulary | `LandingPage` has `#metrc` section (`METRC_SYNCED`, `METRC_REVIEWED`, "Connected to METRC" via T3); `DemoRequestPage` placeholder mentions METRC; `AmbientContext` Deepgram keyterms include `'METRC'`, `'manifest'`. |

### 1.4 Backend Netlify Functions & Utilities (`netlify/functions/`)

#### T3 Proxy, Auth & Connection Management

| File | Functions / Exports | Metrc / T3 Coupling |
|---|---|---|
| `netlify/functions/utils/t3.ts` | `T3Error`, `T3Credentials`, `parseT3Mode()`, `envT3Credentials()`, `withT3()`, `isT3Configured()`, `t3Mode()`, `t3WritesAllowed()`, `t3Request()`, `t3CheckMetrcLogin()`, `t3RegisterMetrcLogin()`, `t3MintSecretKey()`, `t3WhoAmI()`, `t3Licenses()`, `t3PackagePermissions()`, `grantsAction()`, `t3PlantPermissions()`, `t3Collection()`, `t3PackageList()`, `t3Items()`, `t3Strains()`, `t3Locations()`, `t3PlantBatchList()`, `t3HarvestList()`, `t3PlantList()`, `t3PackagesByLabel()`, `t3EligibleTransferPackages()`, `t3ActivePackages()`, `t3TransferInputs()`, `t3Destination()`, `t3Transporter()`, `t3CreateTransfer()`, `t3RecentOutgoing()` | Entire REST client for `https://api.trackandtrace.tools` (`T3_API_URL`). Uses `AsyncLocalStorage` credential scoping, `X-T3-API-Key` header, `/v2/auth/sandbox` JWT exchange, `/v2/auth/credentials`, `/v2/auth/register`, `/v2/auth/secretkey`, `label__eq` OR-chunked queries (chunk size 40), `lastModified__gte` cursors, `collectionMask` projections, and `/v2/transfers/create` with `applyDynamicValidation=true`. |
| `netlify/functions/utils/t3Transfer.ts` | `TransferValidationError`, `isMetrcTag()`, `metrcDateTime()`, `pickTransferType()`, `pickUnit()`, `buildTransferPayload()`, `splitLabels()`, `packageFacts()`, `classifyPackages()` | Hardcodes `TAG_RE = /^1A4[0-9A-Z]{21}$/`; builds Metrc/T3 `{ destinations: [...] }` transfer JSON using numeric Metrc IDs (`recipientId`, `transferTypeId`, `transporterId`, `grossUnitOfWeightId`, `packages[].id`); classifies tags into `eligible`/`active_not_eligible`/`other_license`/`not_found`. |
| `netlify/functions/utils/metrcConnections.ts` | `selfServeAvailable()`, `encryptSecret()`, `decryptSecret()`, `keyHint()`, `registrationSecret()`, `metrcLoginAvailable()`, `mintKeyFromMetrcLogin()`, `allowedCompanyIds()`, `resolveMetrcCredentials()`, `syncCompanyIds()`, `syncGate()`, `verifyKey()`, `connectionDetails()`, `connectionStatus()` | AES-256-GCM encryption under `METRC_CONNECTION_KEY`; minting keys via `T3_REGISTRATION_SECRET`; precedence between `metrc_connections` row and deploy-wide `T3_API_KEY` + `MANIFEST_COMPANY_IDS`. |
| `netlify/functions/utils/metrcConnectionStore.ts` | `findConnection()`, `activeConnectionCompanyIds()`, `saveConnection()`, `recordVerification()`, `recordConnectionError()`, `recordSynced()`, `patchConnection()`, `deleteConnection()` | SQL CRUD on `metrc_connections` (graceful `42P01` fallback if migration 070 not applied). |
| `netlify/functions/utils/manifestAuth.ts` | `authorizeManifestRequest()`, `jsonResponse()` | Gatekeeper for all manifest functions (`t3-*`, `parse-pick-list`, `parse-invoice`, `send-manifest-email`, `manifest-telemetry`). Requires Auth0 Bearer token AND either a stored `metrc_connections` row or `MANIFEST_COMPANY_IDS` allowlist (bypassed when `DEV_BYPASS_AUTH=true`). Returns `auth.t3`. |
| `netlify/functions/metrc-connection.ts` | `handler` (GET / POST / PATCH / DELETE) | Self-serve connection API. Calls `metrcLoginProblem()` (which enforces `METRC_HOST_RE`), `mintKeyFromMetrcLogin()`, `verifyKey()`, and stores encrypted key. |
| `netlify/functions/t3-status.ts` | `handler` (GET) | Wraps `t3WhoAmI()`, `t3Licenses()`, `t3PackagePermissions()` in `withT3(creds)`; records `t3_status_checked` telemetry event. |
| `netlify/functions/t3-verify-packages.ts` | `handler` (POST) | Validates `LICENSE_RE` and `isMetrcTag()`; queries `t3EligibleTransferPackages`, `t3ActivePackages`, and up to 6 `otherLicenses` / account licences; returns `T3VerifyResponse`; records `packages_verified`. |
| `netlify/functions/t3-create-transfer.ts` | `handler` (POST) | Validates `isMetrcTag()`, enforces `t3WritesAllowed()` and `director`+ role on `submit=true`; fetches `t3TransferInputs`, `t3Destination`, `t3Transporter`, `t3EligibleTransferPackages`; calls `buildTransferPayload()` and `t3CreateTransfer()`; diffs `t3RecentOutgoing()` up to 3× to recover `manifestNumber` & `transferId`; records `transfer_validated`/`transfer_submitted`. |

#### Background Metrc → NeuroCann Sync

| File | Functions / Exports | Metrc / T3 Coupling |
|---|---|---|
| `netlify/functions/cron-metrc-sync.ts` | `handler` (`*/15 * * * *`) | Loops over `syncCompanyIds()`, fails stale runs, enqueues `metrc_sync_runs`, POSTs `{ runId }` to `metrc-sync-background`. |
| `netlify/functions/metrc-sync-background.ts` | `handler` (POST, 15-min background function) | Claims queued run, resolves credentials via `syncGate(companyId)`, executes `runMetrcSync()` inside `withT3()`, updates `metrc_connections` (`recordSynced`/`recordConnectionError`), calls `settleTableScoresForRooms()`. |
| `netlify/functions/metrc-sync-start.ts` | `handler` (POST, director+) | Manual "Sync now" / "Dry run" trigger; checks `syncGate()`, enqueues run, kicks `metrc-sync-background`. |
| `netlify/functions/metrc-sync-status.ts` | `handler` (GET) | Reads `metrc_sync_runs`, `metrc_sync_state`, and counts rows with `metrc_id IS NOT NULL` across 7 tables. |
| `netlify/functions/utils/metrcSync.ts` | `resolveSyncCompany()`, `SYNC_LISTS`, `T3_LIST_PATH`, `sinceFor()`, `mapLabState()`, `mapPackageStatus()`, `productTypeForCategory()`, `harvestStrainLabel()`, `mapItem()`, `mapStrain()`, `mapLocation()`, `mapPackage()`, `mapBatchType()`, `mapPlantBatch()`, `mapHarvestStatus()`, `mapHarvest()`, `mapPlantPhase()`, `mapPlant()`, `packageChanges()`, `isCurrent()`, `conflictsFor()` | Pure Metrc/T3 → NeuroCann mapping rules. Requires numeric `Number.isFinite(id)` on every entity (`item.id`, `strain.id`, `loc.id`, `p.id`, `b.id`, `h.id`). Maps Metrc lab enums (`TestPassed`, `NotRequired`, etc.) and product categories. |
| `netlify/functions/utils/metrcSyncRunner.ts` | `SyncT3`, `liveT3`, `SyncStore`, `runMetrcSync()`, `kickBackgroundSync()` | Orchestrates per-licence 13-list sync within 13-min budget, probes `plantPermissions()` to skip cultivation lists on manufacturing licences, tracks per-list cursors, runs `classifySyncedRooms()`. **Already uses dependency injection (`SyncT3`, `SyncStore`) — a strong foundation for provider abstraction.** |
| `netlify/functions/utils/metrcSyncStore.ts` | `MetrcSyncStore`, `stateKey()` | Batched `UNNEST` upserts (`BATCH = 200`) with row-by-row fallback across `metrc_items`, `strains`, `rooms`, `plant_batches`, `harvests`, `plants`, `packages`, `product_types`, `metrc_sync_state`, `metrc_sync_runs`. Binds `metrc_id` as `$…::bigint[]` and keys harvests on `(company_id, metrc_id)`. |
| `netlify/functions/utils/tableScores.ts` | `settleTableScoresForRooms()` | Invoked by `metrc-sync-background` after a sync completes to close table bud-rot scores when synced plants are harvested/destroyed. |

#### Document Parsing, Email, Telemetry, Metrics & Core Facility Endpoints

| File | Functions / Exports | Metrc / T3 Coupling |
|---|---|---|
| `netlify/functions/parse-pick-list.ts` | `handler`, `normalizePickListDoc()`, `SYSTEM_PROMPT`, `TAG_RE` | Hardcodes `TAG_RE = /\b1A4[0-9A-Z]{21}\b/g` in `fullTag()` and instructs Claude in `SYSTEM_PROMPT` to extract 24-character Metrc tags starting with `1A4` plus parenthesized suffix ranges. |
| `netlify/functions/parse-invoice.ts` | `handler`, `normalizeParsed()` | Gated by `authorizeManifestRequest`; records `invoice_parsed` event. Prompt is Apex-oriented and largely compliance-system-agnostic. |
| `netlify/functions/send-manifest-email.ts`, `netlify/functions/utils/email.ts` | `handler`, `sendManifestEmail()`, `manifestAttachmentType()`, `renderInviteEmail()` | Enforces `FILENAME_RE = /^[A-Za-z0-9._-]{1,120}\.(t3csv\|csv)$/`, hardcodes T3 Autofill Metrc instructions in email body, maps `.t3csv` → `application/octet-stream`, and `renderInviteEmail()` describes "Scan each case's Metrc tag" / "Check packages in Metrc". |
| `netlify/functions/utils/teamInvite.ts` | `displayCompanyName()`, invite sender | Injects `pickerUrl` into invite email when `VITE_MANIFEST_DEPLOY_NAME` is set. |
| `netlify/functions/manifest-telemetry.ts`, `utils/manifestTelemetry.ts` | `handler`, `recordManifestEvent()`, `upsertManifestSession()`, `normalizeSessionSnapshot()`, `sessionIdFromHeaders()` | Persists `manifest_sessions` and `manifest_events`. Allowlists client events including `t3csv_exported` and `t3csv_copied`; stores `metrc_checks_count`, `metrc_packages_checked`, `metrc_packages_clean`. |
| `netlify/functions/get-manifest-analytics.ts`, `utils/manifestAnalytics.ts` | `handler`, `aggregateManifestAnalytics()`, `computePickSeconds()`, `emptyManifestAnalytics()` | Aggregates `manifest_sessions` and `manifest_events`; maps delivery channels `metrc_submit`, `metrc_validate`, `t3csv_export`, `email`. |
| `netlify/functions/utils/metrics.ts` | `METRIC_DEFINITIONS`, `COMPUTERS` | Nightly snapshots for `manifest.orders_30d`, `manifest.cases_30d`, `manifest.issues_caught_30d`, `manifest.transfers_submitted_30d` (labeled "Metrc transfers submitted (30d)"). |
| `netlify/functions/get-metrc-items.ts`, `upsert-metrc-item.ts` | `handler` | CRUD for `metrc_items` table; note `upsert-metrc-item.ts` still validates against legacy hardcoded `VALID_PACKAGE_TYPES`. |
| `netlify/functions/get-packages.ts`, `create-package.ts`, `update-package.ts` | `handler`, `formatPackage()` | Reads/writes `metrc_item_id`, `metrc_id`, `metrc_license`, `metrc_lab_state`, `metrc_synced_at`, `is_production_batch`, `is_trade_sample`, `is_donation`, `source_harvest_names`, `source_package_labels`. `update-package.ts` references "METRC reason codes" on quantity adjustment rejection. |
| `netlify/functions/manage-tags.ts` | `handler` | Tag pool CRUD (`tags` table — `plant`, `batch`, `package`). Format-agnostic (`VARCHAR(255)`), so it already accepts non-`1A4` tag strings! |
| `netlify/functions/get-product-types.ts`, `upsert-product-type.ts` | `handler` | Reads/writes `product_types.metrc_item_category`. |
| `netlify/functions/ai-parse.ts` | System prompt, `create_human_tasks`, `assign_tag` tool | System prompt references "Compliance/METRC" and "METRC submissions"; `assign_tag` description says "Assign a specific METRC tag"; harvest context cap comment notes Metrc-synced facilities mirror closed harvests. |

### 1.5 Database Migrations (`migrations/`)

| Migration | Schema Objects | Metrc / T3 Coupling |
|---|---|---|
| `005_add_licenses.sql` | `licenses`, `user_licenses` | Provider-agnostic (`license_number VARCHAR(255)`). Compatible with MO DCR licence numbers (`CUL000030`, `MAN000043`). |
| `015_tags.sql`, `055_tags_package_support.sql` | `tags`, `tag_settings`, `plants.tag`, `plant_batches.tag` | Provider-agnostic (`tag_number VARCHAR(255)`), no `1A4` CHECK constraint. |
| `040_metrc_items_and_package_fields.sql` | `metrc_items`, `packages` columns (`metrc_item_id`, `is_production_batch`, `is_trade_sample`, `is_donation`, `source_harvest_names`, `source_package_labels`, `metrc_synced_at`) | Table named `metrc_items` with `metrc_id BIGINT`. |
| `041_package_adjustments.sql` | `package_adjustments` | CHECK constraint on Metrc-aligned `reason IN ('Waste', 'Moisture Loss', 'Processing Loss', 'Theft', 'Reconciliation')`. |
| `046_product_type_catalog.sql` | `product_types` | Column `metrc_item_category VARCHAR(100)`. |
| `067_metrc_sync.sql` | Unique `(company_id, label)` on `packages`; `metrc_id BIGINT`, `metrc_license VARCHAR(64)`, `metrc_last_modified`, `metrc_synced_at` on `packages`, `strains`, `rooms`, `plants`, `plant_batches`, `harvests`; `packages.metrc_lab_state`; `metrc_sync_state`; `metrc_sync_runs` | **`metrc_id BIGINT` assumes integer primary keys from the state system.** Sync state PK `(company_id, license_number, list)` has no `provider` column. |
| `068_metrc_sync_phase2.sql` | Nullable `harvests.created_by`; partial unique indexes on `(company_id, metrc_id)` for `harvests`, `plants`, `plant_batches` | Harvest upsert conflicts specifically on `(company_id, metrc_id)`. |
| `070_metrc_connections.sql` | `metrc_connections` | **`company_id UUID NOT NULL UNIQUE`** — enforces **at most one** compliance connection per company (blocks running Metrc + GrowerIQ concurrently during transition). Columns `metrc_username`, `metrc_hostname`, `has_t3plus`, `t3plus_tier`, `api_access_level` are T3/Metrc-specific. |
| `071_manifest_sessions.sql` | `manifest_sessions`, `manifest_events` | Columns `metrc_checks_count`, `metrc_packages_checked`, `metrc_packages_clean`; no `provider` column (though JSONB `details` / `issues_caught_counts` are extensible). |

### 1.6 Environment Variables & Deployment Configuration

| File | Variables / Settings | Metrc / T3 Coupling |
|---|---|---|
| `netlify.toml` | Function timeouts (`t3-verify-packages`, `t3-create-transfer`, `parse-pick-list`, `parse-invoice` = 60s), schedule (`cron-metrc-sync` = `*/15 * * * *`), redirect `/manifest` → `/manifest.html` | Scheduled function and timeouts are keyed to `t3-*` and `cron-metrc-sync` function names. |
| `.env.example` | `MANIFEST_COMPANY_IDS`, `VITE_MANIFEST_DEPLOY_NAME`, `METRC_CONNECTION_KEY`, `T3_REGISTRATION_SECRET`, `T3_API_KEY`, `T3_MODE`, `T3_API_URL` (in `utils/t3.ts`), `PICKLIST_PARSE_MODEL`, `INVOICE_PARSE_MODEL` | All server-side compliance auth env vars assume T3 + Metrc. |

### 1.7 Documentation & Test Coverage (`docs/`, `__tests__/`)

**Primary operational & technical docs (must be updated as migration progresses):**
- `CLAUDE.md` (Manifest picker & Metrc sync architecture sections)
- `docs/manifest-t3.md` (T3 auth, modes, `.t3csv`, tag ranges, telemetry)
- `docs/metrc-sync.md` (self-serve connections, 13-list sync, schema, Settings UI)
- `docs/handoff-proper-manifest.md` (Proper deploy runbook)
- `docs/briefs/t3-metrc-sync-brief.md` (sync architecture brief)
- `docs/briefs/proper-chris-wade-2026-11-03.md` & `docs/briefs/proper-chris-wade-2026-11-06.md` (Proper Brands field notes)
- `docs/ROADMAP.md` & `docs/briefs/free-tier-plg-funnels.md` (product roadmap & seam-tool thesis)
- `docs/sales-marketing/` (`README.md`, `blog-content-plan.md`, `modules/packaging-compliance.md`, `modules/cultivation-plant-map.md`, `modules/harvest-pipeline.md`, `modules/extraction.md`, `modules/settings.md`, `modules/sops.md`, `modules/tasks.md`, `modules/trim-sessions.md`) and `docs/llm-plugin.md`

**Automated test suites covering Metrc/T3 behavior (33 test files — regression safety net during refactor):**
- Frontend (`src/manifest/__tests__/`): `connectMetrcGate.test.tsx`, `invoiceMatch.test.ts`, `lucidGreen.test.ts`, `pickList.test.ts`, `pickListPdf.test.ts`, `proper5718.test.ts`, `reconcile.test.ts`, `scanFirst.test.ts`, `t3csv.test.ts`, `tagRanges.test.ts`, `telemetry.test.ts`, `vaultOrder.test.ts`, `vaultWalk.test.ts`, `wedge.test.ts`, `wedgeInput.test.tsx`
- Core UI (`src/components/__tests__/`): `LandingPage.test.tsx`, `MetrcConnectionSection.test.tsx`
- Backend (`netlify/functions/__tests__/`): `cronMetrcSync.test.ts`, `inviteEmail.test.ts`, `manifestAuth.test.ts`, `manifestTelemetry.test.ts`, `metrcConnection.test.ts`, `metrcConnectionStore.test.ts`, `metrcConnections.test.ts`, `metrcSync.test.ts`, `metrcSyncRunner.test.ts`, `metrics.test.ts`, `parseInvoice.test.ts`, `parsePickList.test.ts`, `sendManifestEmail.test.ts`, `t3CreateTransfer.test.ts`, `t3MintKey.test.ts`, `t3Transfer.test.ts`, `teamInvite.test.ts`

---

## 2. Impact Analysis

Missouri's transition runs **January 1, 2027 → ~May 1, 2027** (120 days). During that window, Proper Brands will almost certainly operate in a **mixed-inventory state**: legacy packages in the vault still carrying blue Metrc `1A40C…` tags alongside newly packaged lots tracked in GrowerIQ. After cutover, Missouri operates purely on GrowerIQ while NeuroCann's other state deployments (e.g., Maryland) stay on Metrc.

### 2.1 Comparison: Scenario A (T3 Extends to GrowerIQ) vs. Scenario B (Direct GrowerIQ API / CSV)

| Subsystem | Scenario A: T3 Extends API & `.t3csv` to GrowerIQ | Scenario B: Direct GrowerIQ API or Native CSV Export |
|---|---|---|
| **Auth & Credential Storage** (`metrc_connections`, `metrcConnections.ts`, `ConnectMetrcGate.tsx`, `MetrcConnectionSection.tsx`) | **Partially breaks.** `METRC_HOST_RE` (`*.metrc.com`) blocks GrowerIQ hostnames. `metrc_connections` has `UNIQUE(company_id)`, blocking dual Metrc + GrowerIQ connections during the 120-day transition. If T3 uses a different auth flow or org registration endpoint for GrowerIQ, `mintKeyFromMetrcLogin()` needs branching. | **Breaks completely for MO.** T3 secret keys, `T3_REGISTRATION_SECRET`, `hasT3plus`, and `METRC_HOST_RE` do not apply. Needs GrowerIQ's auth scheme (API key, OAuth2 client credentials, or user token), stored encrypted in a generalized `compliance_connections` table with provider-specific metadata. |
| **Tag Scanning & Validation** (`lib/metrc.ts`, `WedgeInput.tsx`, `ScanSheet.tsx`, `ScanAnySheet.tsx`, `t3Transfer.ts`, `parse-pick-list.ts`, `pickList.ts`) | **Breaks if GrowerIQ uses non-`1A4` tags.** `^1A4[0-9A-Z]{21}$` is hardcoded in 4 files (`src/manifest/lib/metrc.ts`, `netlify/functions/utils/t3Transfer.ts`, `netlify/functions/parse-pick-list.ts`, `src/manifest/lib/pickList.ts`), and 3 scanner components auto-submit specifically on `t.length >= 24 && isMetrcTag(t)`. | **Same breakage as Scenario A.** Additionally, if GrowerIQ uses 2D barcodes (QR / DataMatrix) with URLs or structured payloads (GS1/JSON/UUID), scanner parsing must distinguish GrowerIQ QR payloads from Lucid Green QRs (`qr.lcdg.io`). ZXing in `Scanner.tsx` already decodes `QR_CODE` and `DATA_MATRIX`. |
| **Apex Pick List & PDF Ingestion** (`parse-pick-list.ts`, `pickList.ts`, `pickListPdf.ts`, `recorded.ts`) | **Breaks if Apex renames columns or changes lot/tag formatting.** `COLS.metrcPackageId` (`"metrc package id"`), `SYSTEM_PROMPT` (`1A4…` 24-char instruction), `RANGE_RE`, and `parseSuffixRanges()` assume Metrc-style sequential numeric tag suffixes. | **Same breakage as Scenario A.** Also check whether Apex Trading integrates directly with GrowerIQ (and what IDs it prints in Batch ID / Package ID on PDF invoices and CSV exports). |
| **Package Verification & Reconciliation** (`t3-verify-packages.ts`, `reconcile.ts`, `scanFirst.ts`, `MetrcCard.tsx`) | **Partially intact if T3 normalizes response shapes.** If T3 exposes `/v2/packages/active` or a GrowerIQ-equivalent endpoint with matching `T3Package` fields, `reconcile.ts` mostly survives — except `labTestingState` regex (`/TestPassed\|NotRequired…/`) and `packageId: number` if GrowerIQ IDs are strings/UUIDs. | **Requires a new provider implementation.** `t3-verify-packages` must dispatch to a `GrowerIqDirectProvider` that queries GrowerIQ's inventory/package/lot endpoints and normalizes results into `CompliancePackageFacts`. `reconcile.ts` stays intact once fed normalized facts. |
| **Transfer Export File** (`t3csv.ts`, `ReviewScreen.tsx`, `send-manifest-email.ts`, `utils/email.ts`) | **Breaks if `.t3csv` schema changes for GrowerIQ.** `HEADER_ROWS` in `t3csv.ts` mirrors Metrc's exact Kendo UI form bindings (`destination in line.Destinations`, `transporterDetail.DriverOccupationalLicenseNumber`). A GrowerIQ T3 Autofill file will almost certainly have different column bindings and possibly a different file extension. | **`.t3csv` is obsolete for MO.** Must add a GrowerIQ native transfer CSV/JSON exporter (matching GrowerIQ's bulk transfer import spec, if one exists) or rely primarily on direct API submission. `FILENAME_RE` in `send-manifest-email.ts` and email body instructions must become adapter-driven. |
| **Direct Transfer Submission** (`t3-create-transfer.ts`, `t3Transfer.ts`) | **Breaks on Metrc-specific transfer inputs.** Metrc-specific concepts (`TRANSFER_TYPES`, `requiresDestinationGrossWeight`, numeric `recipientId`/`transporterId`/`unitsOfMeasure`, 00:01–23:59 naive local timestamps, diffing `/v2/transfers/outgoing/active` to recover `manifestNumber`) may differ in GrowerIQ even behind T3. | **Full new adapter required.** Must implement GrowerIQ's native manifest/transfer creation endpoint (validation + submit), mapping `DestinationHeader`, `TransporterProfile`, and `PackageRow[]` to GrowerIQ's payload and returning GrowerIQ's manifest/transfer reference ID directly. |
| **15-Minute Facility Sync** (`cron-metrc-sync.ts`, `metrc-sync-background.ts`, `metrcSync.ts`, `metrcSyncRunner.ts`, `metrcSyncStore.ts`) | **Breaks on IDs, endpoints, and enums.** `metrc_id BIGINT` across 7 tables and `Number.isFinite(id)` guards fail if GrowerIQ uses UUID/string IDs. `T3_LIST_PATH`, `collectionMask`, `lastModified__gte`, `plantPermissions()`, and `CATEGORY_RULES`/`mapLabState()` must support GrowerIQ's taxonomy. | **Requires new sync adapter + schema extension.** `metrcSyncRunner.ts` is already cleanly DI-structured (`SyncT3` interface), so a `GrowerIqSyncClient` can plug into the same orchestration loop once `external_id TEXT` / `external_system` columns replace `metrc_id BIGINT` assumptions and pagination/cursors match GrowerIQ's API. |
| **License Routing** (`CUL000030`, `MAN000043`, `MAN000020` in `storage.ts`, `order.ts`, `metrc.ts`, `ReviewScreen.tsx`) | **Mostly intact.** MO DCR issues `CUL000030`, `MAN000043`, `MAN000020`, `DIS000xxx` independently of Metrc. However, verify whether GrowerIQ stores/formats license numbers with dashes, state prefixes, or distinct facility UUIDs, and whether GrowerIQ still requires one transfer per origin licence. | **Same as Scenario A**, plus direct API transfer creation may require resolving MO license numbers to GrowerIQ internal facility/location UUIDs via a GrowerIQ facilities lookup. |
| **Core Facility UI & Packages** (`PackageCard.tsx`, `PackageDetailModal.tsx`, `CreatePackageModal.tsx`, `MetrcConnectionSection.tsx`, `MetrcSyncSection.tsx`) | **UX/label drift + lock check.** `pkg.metrcId != null` controls read-only field locking and the "Metrc" badge. Works only if GrowerIQ synced rows populate a generalized `externalId` check; otherwise synced GrowerIQ packages look unmanaged and editable. | **Same as Scenario A**, plus Settings → Metrc must become Settings → Compliance (or support a provider selector: Metrc via T3 vs GrowerIQ) and `CreatePackageModal` / `metrc_items` should display the active provider's item catalog. |
| **Telemetry & Reporting** (`telemetry.ts`, `manifestTelemetry.ts`, `manifestAnalytics.ts`, `ManifestOutcomes.tsx`, `metrics.ts`) | **Functionally intact, semantically inaccurate.** Sessions/events keep recording, but labels (`Metrc package checks`, `blocked_in_metrc`, `.t3csv files exported`, `Metrc transfers submitted (30d)`) misattribute GrowerIQ activity to Metrc/T3 unless a `provider` field is added. | **Same as Scenario A.** Adding an optional `provider` column on `manifest_sessions` / `manifest_events` and genericized delivery channel keys (`csv_export`, `api_validate`, `api_submit`) preserves backwards compatibility with all historical Metrc data. |

### 2.2 What Stays Intact Across Both Scenarios

The following subsystems have **zero or trivial coupling** to Metrc/T3 and remain completely reusable:

- **Auth0 authentication & multi-tenant isolation** (`src/manifest/auth.tsx`, `netlify/functions/utils/auth.ts`, `company_id` scoping across Postgres).
- **Standalone `/manifest` PWA shell, responsive phone/laptop layouts, and offline `localStorage` persistence** (`src/manifest/App.tsx`, `DesktopLayout.tsx`, `PickListScreen.tsx`, `LinesPane.tsx`, `ScanPane.tsx`, `ui.tsx`).
- **Hardware barcode scanning plumbing**: ZXing camera reader (`Scanner.tsx` already supports Code 128, Code 39, QR, and Data Matrix) and uncontrolled DOM keyboard-wedge capture (`WedgeInput.tsx`) — only the tag validator and auto-submit trigger need to be pluggable.
- **Vault walk sorting & drag-to-reorder** (`vaultOrder.ts`, `VaultWalkCard.tsx`).
- **Invoice PDF/photo/CSV parsing & line-to-price matching** (`parse-invoice.ts`, `invoice.ts`, `invoiceMatch.ts`, `documentUpload.ts`, `utils/documentParse.ts`).
- **Lucid Green QR mis-scan detection** (`lucidGreen.ts`) — only the user-facing error text changes from "scan the blue Metrc barcode" to provider-appropriate guidance.
- **Core operational domains**: Plant Map (grid, bud-rot health events, hotspots, move planner, cohorts, table room sheets), Trim Sessions, Harvest Day live weighing cockpit, Extraction runs & backward planner, Human Tasks, Ordering/CRM email threads, Reports builder, Supply inventory, and MCP server.
- **Tag pool & license tables**: `tags.tag_number` (`VARCHAR(255)`) and `licenses.license_number` (`VARCHAR(255)`) have no Metrc format constraints.

### 2.3 High-Risk Hidden Breakages to Address First

1. **Four hardcoded `1A4` regexes + 24-character auto-submit triggers**: `src/manifest/lib/metrc.ts`, `netlify/functions/utils/t3Transfer.ts`, `netlify/functions/parse-pick-list.ts`, `src/manifest/lib/pickList.ts`, plus `t.length >= 24 && isMetrcTag(t)` in `WedgeInput.tsx`, `ScanSheet.tsx`, and `ScanAnySheet.tsx`. If GrowerIQ tags are not 24-char `1A4…` strings, pickers will be completely blocked from scanning on day 1.
2. **`BIGINT` primary keys (`metrc_id`) across 7 tables**: `packages`, `metrc_items`, `strains`, `rooms`, `plants`, `plant_batches`, `harvests` (migrations `040`, `067`, `068`), plus `Number.isFinite(id)` guards in `metrcSync.ts` and `number` types in `shared/manifest/t3.ts`. GrowerIQ IDs may be UUIDs or alphanumeric strings; migrating to `external_system TEXT` + `external_id TEXT` (while preserving `metrc_id BIGINT` for backwards compatibility) avoids a blocking rewrite later.
3. **Single-connection-per-company constraint (`UNIQUE(company_id)` on `metrc_connections`)**: During the Jan 1 – May 1, 2027 transition, Proper Brands may need to read historical/remaining Metrc inventory AND new GrowerIQ inventory simultaneously.
4. **Cross-cutting `authorizeManifestRequest` coupling**: Currently `parse-pick-list`, `parse-invoice`, `send-manifest-email`, and `manifest-telemetry` all authorize via `resolveMetrcCredentials(companyId)`. A company on GrowerIQ without a Metrc/T3 key would get 403s on PDF parsing and email export unless `authorizeManifestRequest` checks *any* active compliance connection (or `MANIFEST_COMPANY_IDS`).
5. **Dual-system lot/case reconciliation during cutover**: If GrowerIQ migrates existing Metrc packages into new GrowerIQ package IDs (or retains Metrc tags as an alias), Apex may print one identifier while the physical box carries another. The reconciliation engine needs alias-aware matching (`tag` OR `legacyTag`).

---

## 3. Adapter Architecture

### 3.1 Design Principles

1. **Zero regressions for Metrc states**: Existing `metrc-t3` behavior (all 33 test files, `proper.neurocann.app`, Maryland/Holland, CO, MI) remains the default implementation. Existing Netlify endpoint paths (`t3-status`, `t3-verify-packages`, `t3-create-transfer`, `metrc-connection`, `metrc-sync-*`) stay backwards-compatible while delegating to the compliance service layer (or coexisting alongside provider-agnostic `/compliance-*` routes).
2. **Transport-agnostic domain layer**: Separate **what the state system is** (`ComplianceSystem`: `'metrc' | 'groweriq'`) from **how NeuroCann talks to it** (`ComplianceProviderId`: `'metrc-t3' | 'groweriq-t3' | 'groweriq-direct'`). This lets Scenario A (`groweriq-t3`) and Scenario B (`groweriq-direct`) share the same GrowerIQ tag policy, license routing, and UI while swapping only the transport client and auth adapter.
3. **Dual-system transition support**: A single company can hold multiple active connections (e.g., `metrc-t3` in read-only + `groweriq-direct` or `groweriq-t3`), and the scanner's `TagFormatPolicy` can run in **composite mode** accepting both Metrc `1A4…` and GrowerIQ IDs during the 120-day transition.
4. **Additive schema evolution**: Never drop or rename `metrc_*` columns destructively in one step. Add `external_system` / `external_id` and `compliance_connections` additively, keep `metrc_id` populated for Metrc rows, and backfill/read both cleanly.

### 3.2 High-Level Module Boundaries

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Frontend: Manifest Picker (src/manifest/) & Main App Settings/Packages     │
│                                                                            │
│  TagFormatPolicy (shared/compliance/tags.ts)                               │
│    ├─ METRC_TAG_POLICY       (24-char 1A4…, suffix=7, auto-submit @ 24)    │
│    ├─ GROWERIQ_TAG_POLICY    (TBD from spec; suffix/QR/Enter-terminated)   │
│    └─ compositeTagPolicy()   (Jan–May 2027 MO transition: Metrc + GIQ)     │
│                                                                            │
│  TransferExportRegistry (src/manifest/lib/compliance/exporters/)           │
│    ├─ T3MetrcCsvExporter     (existing t3csv.ts — .t3csv, 26 cols)         │
│    ├─ T3GrowerIqCsvExporter  (Scenario A — if T3 ships GrowerIQ autofill)  │
│    └─ GrowerIqCsvExporter    (Scenario B — native GrowerIQ CSV/JSON)       │
│                                                                            │
│  Reconciliation (reconcile.ts) — pure, operates on CompliancePackageFacts  │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │ HTTPS + Auth0 Bearer + X-Manifest-Session-Id
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Backend: Netlify Functions (netlify/functions/)                            │
│                                                                            │
│  Handlers (thin):                                                          │
│    compliance-connection (alias: metrc-connection)                         │
│    compliance-status / verify-packages / create-transfer (aliases: t3-*)   │
│    cron-compliance-sync / compliance-sync-background (aliases: metrc-*)    │
│                                                                            │
│  ComplianceResolver (netlify/functions/utils/compliance/resolver.ts)       │
│    └─ resolves company's active ComplianceConnection(s) + credentials      │
│                                                                            │
│  ComplianceProvider Registry (netlify/functions/utils/compliance/)         │
│    ├─ MetrcT3Provider        (wraps existing utils/t3.ts + t3Transfer.ts)  │
│    ├─ GrowerIqT3Provider     (Scenario A: T3 transport + GIQ mapper)       │
│    └─ GrowerIqDirectProvider (Scenario B: direct GrowerIQ REST client)     │
│                                                                            │
│  ComplianceSyncRunner (generalizes metrcSyncRunner.ts + metrcSyncStore.ts) │
└───────────────────────────────────┬────────────────────────────────────────┘
                                    │
                                    ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Neon PostgreSQL                                                            │
│  compliance_connections (multi-provider per company, AES-256-GCM secrets)  │
│  packages / plants / harvests / items / strains / rooms / plant_batches    │
│    → existing metrc_id BIGINT kept + external_system TEXT, external_id TEXT│
│  compliance_sync_state / compliance_sync_runs (keyed by provider)          │
│  manifest_sessions / manifest_events (+ provider TEXT)                     │
└────────────────────────────────────────────────────────────────────────────┘
```

### 3.3 Proposed File Layout

```text
shared/compliance/
  types.ts              # ComplianceSystem, ComplianceProviderId, ComplianceMode, ExternalId,
                        # ComplianceLicense, CompliancePackageFacts, ComplianceTransferRequest/Response
  tags.ts               # TagFormatPolicy, METRC_TAG_POLICY, GROWERIQ_TAG_POLICY, compositeTagPolicy()
  connection.ts         # Provider-agnostic connection status & connect request union types
  sync.ts               # Provider-agnostic sync run/list/status wire contracts

src/manifest/lib/compliance/
  exporters/
    types.ts            # TransferExportAdapter, TransferExportFile
    t3MetrcCsv.ts       # Wraps existing src/manifest/lib/t3csv.ts (unchanged output)
    growerIqCsv.ts      # Scenario A (.t3csv GrowerIQ) or Scenario B (native GrowerIQ CSV)
    registry.ts         # getTransferExporter(providerId, formatId?)
  client.ts             # Generalized API client (replaces direct t3api.ts calls behind facade)

netlify/functions/utils/compliance/
  provider.ts           # ComplianceProvider, ComplianceAuthAdapter, ComplianceSyncSource interfaces
  registry.ts           # getComplianceProvider(providerId)
  resolver.ts           # resolveCompanyConnections(), resolveProviderForTag(), authorizeManifestRequest()
  providers/
    metrcT3.ts          # Wraps utils/t3.ts + utils/t3Transfer.ts + utils/metrcSync.ts
    growerIqT3.ts       # Scenario A implementation (once T3 publishes GrowerIQ endpoints)
    growerIqDirect.ts   # Scenario B implementation (once GrowerIQ publishes API spec)
```

### 3.4 Concrete TypeScript Interfaces

#### A. Shared Core & Tag Format Policy (`shared/compliance/types.ts` & `tags.ts`)

```ts
/** The underlying state seed-to-sale platform. */
export type ComplianceSystem = 'metrc' | 'groweriq';

/** Concrete transport/integration binding. */
export type ComplianceProviderId = 'metrc-t3' | 'groweriq-t3' | 'groweriq-direct';

/** NeuroCann write-safety gate, enforced server-side regardless of upstream permissions. */
export type ComplianceMode = 'read-only' | 'sandbox' | 'live';

/** Always string so integer IDs (Metrc) and UUID/alphanumeric IDs (GrowerIQ) coexist cleanly. */
export type ExternalId = string;

export type NormalizedLabState = 'not_submitted' | 'submitted' | 'passed' | 'failed';

export type CompliancePackageState =
  | 'eligible'
  | 'active_not_eligible'
  | 'other_license'
  | 'not_found';

export interface ComplianceLicense {
  licenseNumber: string;
  licenseName: string;
  /** Provider-internal facility ID when distinct from licenseNumber (e.g., GrowerIQ UUID). */
  externalFacilityId?: ExternalId;
  canCreateTransfer?: boolean | null;
}

export interface CompliancePackageFacts {
  provider: ComplianceProviderId;
  tag: string;
  /** Alternate identifier (e.g., legacy Metrc 1A4 tag mapped during MO cutover). */
  aliases?: string[];
  state: CompliancePackageState;
  externalId?: ExternalId;
  licenseNumber?: string;
  itemName?: string;
  productCategory?: string;
  strainName?: string;
  quantity?: number;
  unit?: string;
  unitWeight?: number | null;
  unitWeightUnit?: string | null;
  sourcePackageLabels?: string[];
  productionBatchNumber?: string | null;
  /** Provider-normalized lab verdict so reconcile.ts is state-system agnostic. */
  labState?: NormalizedLabState;
  /** Original provider lab status string for display/audit (e.g. "TestPassed"). */
  rawLabTestingState?: string;
  packagedDate?: string | null;
  locationName?: string | null;
  reason?: string;
}

export interface TagFormatPolicy {
  readonly id: ComplianceSystem | 'mo-transition';
  /** Human-readable label for prompts/toasts ("Metrc tag", "GrowerIQ tag", "case tag"). */
  readonly displayName: string;
  readonly hint: string;
  readonly placeholder: string;
  /** Trailing character count emphasized by LotDigits / TagText (7 for Metrc; configurable for GIQ). */
  readonly suffixLength: number;
  /** Normalize raw barcode/manual input (trim, casing, strip non-payload delimiters). */
  normalize(raw: string): string;
  /** True if the normalized string is a valid package/lot identifier for this policy. */
  isValidTag(raw: string): boolean;
  /** Extract all valid tags from free-form text (Apex Batch ID, Note, pasted text). */
  extractTags(text: string): string[];
  /** Expand explicit tag ranges (e.g. 1A4…121-131); empty array if provider IDs are non-sequential. */
  expandRanges(text: string, cap?: number): string[];
  /**
   * True when keyboard-wedge / manual input can auto-submit without Enter/Tab.
   * For fixed-length Metrc (24 chars) this returns true when length >= 24 && isValidTag;
   * for variable-length GrowerIQ IDs this returns false so WedgeInput waits for Enter/Tab.
   */
  shouldAutoSubmitInput(raw: string): boolean;
  /** Copy shown when a Lucid Green CaseID / LucidID QR is scanned by mistake. */
  lucidMisscanMessage(kind: 'case' | 'item'): string;
}
```

> **Transition benefit:** During Jan 1 – May 1, 2027, Proper Brands configures `compositeTagPolicy([METRC_TAG_POLICY, GROWERIQ_TAG_POLICY])`. `isValidTag()` accepts both legacy blue Metrc tags and new GrowerIQ labels; `shouldAutoSubmitInput()` only auto-submits fixed-length Metrc tags and relies on the scanner's Enter/Tab terminator for variable-length GrowerIQ barcodes; and the backend routes each scanned tag to the matching provider via `tag.startsWith('1A4') ? 'metrc-t3' : growerIqProvider`.

#### B. Client Transfer-Export Adapter (`src/manifest/lib/compliance/exporters/types.ts`)

```ts
import type { DestinationHeader, PackageRow, TransporterProfile } from '../../../types';
import type { ComplianceProviderId } from '../../../../../shared/compliance/types';

export interface TransferExportFile {
  originLicense: string;
  filename: string;
  content: string;
  mimeType: string;
  packageCount: number;
  totalGrossG: number;
  totalWholesale: number;
}

export interface TransferExportAdapter {
  readonly id: string;
  readonly provider: ComplianceProviderId;
  readonly label: string;              // e.g. "T3 Autofill (.t3csv)" | "GrowerIQ CSV (.csv)"
  readonly extension: string;          // ".t3csv" | ".csv"
  readonly mimeType: string;           // "application/octet-stream" | "text/csv"
  readonly transferTypes: readonly string[];
  /** Guidance banner shown in ReviewScreen above the file cards. */
  readonly reviewNotice: { title: string; body: string };
  /** Plain-text instructions appended to outbound emails in send-manifest-email. */
  readonly emailInstructions: string;
  buildFiles(
    rows: PackageRow[],
    header: DestinationHeader,
    transporter: TransporterProfile,
    invoiceLabel: string,
  ): TransferExportFile[];
}
```

`T3MetrcCsvExporter` wraps the existing `buildT3Files()` in `src/manifest/lib/t3csv.ts` verbatim — zero changes to its 26-column output, `T3_CSV_MIME`, layover handling, or filename format. `send-manifest-email.ts` accepts `instructions` (or looks up the adapter by `exportFormatId`) and widens `FILENAME_RE` only for registered adapter extensions.

#### C. Server-Side Compliance Provider (`netlify/functions/utils/compliance/provider.ts`)

```ts
import type {
  ComplianceLicense,
  ComplianceMode,
  CompliancePackageFacts,
  ComplianceProviderId,
  ComplianceSystem,
  ExternalId,
} from '../../../../shared/compliance/types';
import type { T3TransferHeader, T3Transporter, T3TransferPackage } from '../../../../shared/manifest/t3';

export interface DecryptedCredentials {
  provider: ComplianceProviderId;
  mode: ComplianceMode;
  /** Encrypted JSON payload decrypted in-memory (e.g. { apiKey } for T3, { clientId, clientSecret, baseUrl } for GIQ). */
  secret: Record<string, string>;
  source: 'connection' | 'env';
  connectionId?: string;
}

export interface ProviderStatus {
  provider: ComplianceProviderId;
  system: ComplianceSystem;
  configured: boolean;
  connected: boolean;
  mode: ComplianceMode;
  accountLabel?: string;       // username / client label
  hostname?: string;
  licenses?: ComplianceLicense[];
  /** Provider-specific metadata (e.g. T3+ tier/subscriptionStatus). */
  meta?: Record<string, unknown>;
  error?: string;
}

export interface NormalizedTransferRequest {
  licenseNumber: string;
  header: T3TransferHeader;
  transporter: T3Transporter;
  packages: T3TransferPackage[];
  submit: boolean;
}

export interface NormalizedTransferResponse {
  provider: ComplianceProviderId;
  mode: ComplianceMode;
  submitted: boolean;
  message: string;
  manifestNumber: string | null;
  externalTransferId: ExternalId | null;
  packageCount: number;
  totalGrossG: number;
  totalWholesale: number;
  recipient: { externalId: ExternalId; licenseNumber: string; facilityName: string };
  transporter?: { externalId: ExternalId; licenseNumber: string; facilityName: string };
  transferTypeName: string;
  warnings: string[];
}

export type SyncEntityKind =
  | 'items'
  | 'strains'
  | 'locations'
  | 'packages'
  | 'plant_batches'
  | 'harvests'
  | 'plants';

export interface ComplianceProvider {
  readonly id: ComplianceProviderId;
  readonly system: ComplianceSystem;

  /** Validate credentials and list accessible licences + transfer permissions. */
  checkStatus(creds: DecryptedCredentials): Promise<ProviderStatus>;

  /** Exchange user-submitted connect payload (T3 key, Metrc login, GIQ API key/OAuth) into storable secret + identity. */
  connect(input: unknown, mode: ComplianceMode): Promise<{
    secret: Record<string, string>;
    secretHint: string;
    identity: { accountLabel: string | null; hostname: string | null; licenses: ComplianceLicense[]; meta?: Record<string, unknown> };
    warnings: string[];
  }>;

  /** Look up scanned case tags on origin licence (and fallback licences) and return normalized facts. */
  verifyPackages(
    creds: DecryptedCredentials,
    req: { licenseNumber: string; tags: string[]; otherLicenses?: string[] },
  ): Promise<CompliancePackageFacts[]>;

  /** Validate (submit=false) or create (submit=true) an outbound transfer manifest. */
  createTransfer(
    creds: DecryptedCredentials,
    req: NormalizedTransferRequest,
  ): Promise<NormalizedTransferResponse>;

  /** Sync lists supported by this provider, in dependency order. */
  readonly syncLists: readonly string[];

  /** Fetch one sync list incrementally (when supported) and return normalized NeuroCann upsert rows. */
  fetchSyncList(
    creds: DecryptedCredentials,
    args: { licenseNumber: string; list: string; since?: Date },
  ): Promise<unknown[]>;

  /** Optional probe to skip cultivation lists on manufacturing-only licences. */
  hasCultivationAccess?(creds: DecryptedCredentials, licenseNumber: string): Promise<boolean>;
}
```

### 3.5 Database Evolution Plan (Non-Breaking, Additive)

When Phase 1 begins, apply a single additive migration (e.g., `migrations/072_compliance_providers.sql`):

1. **Multi-provider connections**: Either extend `metrc_connections` with `provider VARCHAR(32) NOT NULL DEFAULT 'metrc-t3'`, `config JSONB NOT NULL DEFAULT '{}'::jsonb`, and replace `UNIQUE(company_id)` with `UNIQUE(company_id, provider)` — **or** create `compliance_connections` and keep `metrc_connections` as a compatibility view/mirror during rollout. Extending `metrc_connections` (or migrating rows cleanly) lets a Missouri company hold `metrc-t3` (paused/read-only) and `groweriq-*` (active) simultaneously.
2. **String external IDs alongside `metrc_id`**: On `packages`, `metrc_items`, `strains`, `rooms`, `plants`, `plant_batches`, and `harvests`, add:
   - `external_system VARCHAR(32)` (backfilled to `'metrc'` wherever `metrc_id IS NOT NULL`)
   - `external_id TEXT` (backfilled to `metrc_id::text` wherever `metrc_id IS NOT NULL`)
   - Partial unique indexes on `(company_id, external_system, external_id) WHERE external_id IS NOT NULL` (matching migration `068`'s harvest/plant/batch constraints without dropping `metrc_id`).
   - Frontend `PackageCard.tsx` and `PackageDetailModal.tsx` switch from `pkg.metrcId != null` to `Boolean(pkg.externalId || pkg.metrcId)` and display the badge from `pkg.externalSystem` (`Metrc` vs `GrowerIQ`).
3. **Sync state & runs**: Add `provider VARCHAR(32) NOT NULL DEFAULT 'metrc-t3'` to `metrc_sync_state` (widening PK to `(company_id, provider, license_number, list)`) and `metrc_sync_runs` (widening the partial unique running lock to `(company_id, provider) WHERE status = 'running'`).
4. **Telemetry**: Add `provider VARCHAR(32)` (nullable, default `'metrc-t3'` for legacy rows) to `manifest_sessions` and `manifest_events`, and add provider-neutral event types (`csv_exported`, `csv_copied`, `compliance_status_checked`) while keeping existing `t3csv_*` events readable in `ManifestOutcomes.tsx`.
5. **Origin licence defaults**: Move `DEFAULT_LICENSES` (`CUL000030` / `MAN000043`) out of a hardcoded client constant into company-level licence metadata (from `licenses` table or active connection's `licenses` list), falling back to device `localStorage` and existing defaults so Proper's current devices see zero disruption.

### 3.6 Protecting Existing Metrc States & Proper Brands Operations

- **Default provider binding**: Every existing company without an explicit provider selection resolves to `'metrc-t3'`. All existing `t3-*` and `metrc-*` endpoints remain live and route through `MetrcT3Provider`.
- **Feature-flagged per-company activation**: GrowerIQ options in `ConnectMetrcGate` / `Settings → Compliance` are gated by a per-company or environment flag (e.g., `VITE_ENABLE_GROWERIQ` / company state metadata) until GrowerIQ's spec and sandbox are verified.
- **No breaking change to `OrderState` in `localStorage`**: Mid-pick orders saved on Proper's tablets (`manifest-picker:order:v1`) keep loading cleanly; new fields (`provider`, `exportFormat`) are optional with `'metrc-t3'` fallback.
- **Re-use existing `reconcile.ts` math**: By normalizing `labState: NormalizedLabState` inside each provider adapter, `reconcile.ts` stops parsing Metrc-specific strings directly while keeping 100% of its existing test suite green.

---

## 4. Open Questions & Action Checklist

### 4.1 Technical Questions for Track & Trace Tools (`matt@trackandtrace.tools`)

1. **Roadmap & delivery dates**: What is T3's target ship date for Missouri GrowerIQ support relative to the **Jan 1, 2027** go-live and **May 1, 2027** transition close? Will read endpoints ship before transfer creation?
2. **API surface & path parity**: Will GrowerIQ live under the same `https://api.trackandtrace.tools/v2/...` REST API (same `X-T3-API-Key`, `collectionMask`, `filter=label__eq:…`, `filter=lastModified__gte:…`, `page`/`pageSize`), or a separate `/v3` / `/groweriq` namespace with different payload schemas?
3. **Authentication & org seat registration**: Will `POST /v2/auth/credentials`, `POST /v2/auth/register` (`T3_REGISTRATION_SECRET`), and `POST /v2/auth/secretkey` work for GrowerIQ logins? What `hostname` value(s) will Missouri GrowerIQ use (since `METRC_HOST_RE` currently validates `*.metrc.com`)?
4. **Dual-system billing during transition**: During Jan–May 2027, if Proper Brands connects both their MO Metrc login and their MO GrowerIQ login under NeuroCann's T3+ organisation, does that consume 1 seat or 2 seats? Are there rate limits on 15-minute multi-licence syncs on GrowerIQ?
5. **`.t3csv` / CSV Form Fill extension**: Does T3 plan to support browser-extension CSV Autofill for GrowerIQ transfers? If yes, will the file extension stay `.t3csv` or change, and when can we get a sample header template?
6. **Sandbox / UAT**: Will `POST /v2/auth/sandbox` work against Missouri's GrowerIQ sandbox environment, and what are the prerequisites for an operator login to access it?
7. **Entity IDs & permissions**: In T3's GrowerIQ responses, are package/item/transfer/facility IDs integers or strings/UUIDs? Does `/v2/permissions` (`new_transfer`, `plants`) map cleanly onto GrowerIQ roles?

### 4.2 Technical Questions for GrowerIQ (and Missouri DCR Specs)

1. **Official API & vendor integration program**: Does Missouri's GrowerIQ deployment expose an official third-party REST API (integrator API keys / OAuth2) directly to software vendors like NeuroCann, and what is the vendor onboarding / certification timeline?
2. **Authentication & scoping**: What auth mechanism does GrowerIQ use (per-facility API key, OAuth2 authorization code / client credentials, or user login)? Can credentials be scoped read-only vs transfer-write?
3. **Tag / package / lot identifier format**:
   - What is the exact format of GrowerIQ package/case, lot/batch, and plant identifiers (length, prefix, character set, check digit, sequential vs random/UUID)?
   - What physical barcode symbology is printed on Missouri labels (1D Code 128, Code 39, QR code, Data Matrix, GS1-128)? If 2D QR/DataMatrix, what is the raw encoded string (plain ID vs URL vs structured payload)?
   - What happens to existing Metrc `1A40C…` tags in inventory on Jan 1, 2027 — are they preserved as primary IDs, stored as legacy aliases, or physically re-tagged?
4. **License number continuity**: Do Missouri DCR license numbers (`CUL000030`, `MAN000043`, `MAN000020`, `DIS000xxx`) remain verbatim in GrowerIQ, and are transfers still strictly scoped per origin license?
5. **Transfer / manifest creation API & CSV import**:
   - Does GrowerIQ support a native CSV/spreadsheet bulk upload for outbound transfers/manifests? If so, can we get the template spec?
   - What fields are required by GrowerIQ's transfer/manifest API (transfer types, wholesale pricing rules, gross weight units, transporter/driver/vehicle IDs vs free-text, planned route, departure/arrival timestamps & timezone format)?
   - Does transfer creation return a manifest number / transfer ID synchronously, or require polling an outgoing transfers list?
6. **Sync endpoints, pagination & incremental cursors**: What endpoints cover items/SKUs, strains/cultivars, rooms/locations, packages/lots, immature plant batches, harvests, and tagged plants? Is incremental filtering (`updated_since` / cursor / webhook) supported, and what are the rate limits?
7. **State enumerations**: What are GrowerIQ's canonical enums for package statuses (active, hold, in-transit, finished), lab testing / COA statuses, product categories, and quantity adjustment reason codes?
8. **Sandbox / UAT access**: When will a Missouri GrowerIQ sandbox environment and test licences be available for integrators?

### 4.3 Operational Questions for Proper Brands (Chris Wade, Brian Larsen, Jacob Modrusic, Nick Fedoronko)

1. **Proper's cutover calendar**: Which dates are Proper's 3 licences (`CUL000030`, `MAN000043`, `MAN000020`) scheduled to begin onboarding and cutting over to GrowerIQ within Missouri's Jan 1 – May 1, 2027 window?
2. **Apex Trading's MO GrowerIQ plan**: Has Apex confirmed how it will integrate with GrowerIQ? Specifically, will the **Apex invoice PDF** and **orders CSV export** change their column headers (`Metrc Package ID`, `Batch ID`), lot format, or parenthesized case-tag range notation (`(#143967-143980)`)? Can Proper send a sample post-cutover PDF/CSV as soon as Apex updates?
3. **Physical labels in the vault during transition**: During the 120-day overlap, will cases carry blue Metrc tags, new GrowerIQ labels, and Lucid Green white CaseID QRs at the same time? Which barcode should pickers scan for legacy vs new cases, and will USB/Bluetooth wedge scanners require reprogramming (e.g. 1D-only vs 2D imager guns)?
4. **Dual-system visibility needs**: During Jan–May 2027, does Proper need NeuroCann to keep syncing Metrc (historical / remaining vault stock) while bringing GrowerIQ online, or will they cut over cleanly per licence?
5. **Preferred manifest workflow**: Once GrowerIQ is live, does Proper prefer (a) direct manifest submission from NeuroCann's `/manifest` picker (via T3 or GrowerIQ API), (b) T3 Autofill file export if T3 ships it, or (c) native GrowerIQ CSV upload? Who will serve as the read-only pilot lead?
6. **SKU / approval numbers**: Earlier notes (`proper-chris-wade-2026-11-03.md`) flagged checking Missouri's product approval number / SKU per package — does Missouri DCR's GrowerIQ rollout change how product approval IDs are tracked?

---

### 4.4 Phased Implementation Roadmap

| Phase | Target Window | Dependencies / Gates | Concrete Deliverables |
|---|---|---|---|
| **Phase 0: Prep & Outreach (No Behavior Change)** | **Dec 2026** (immediate) | None — can start before MO/GrowerIQ specs land. | 1. Send technical question sets to `matt@trackandtrace.tools`, GrowerIQ vendor support, and Proper Brands.<br>2. Introduce `shared/compliance/tags.ts` (`TagFormatPolicy` with `METRC_TAG_POLICY` as default) and replace the 4 scattered `1A4` regexes and 3 hardcoded `length >= 24` checks with the policy abstraction.<br>3. Introduce `TransferExportAdapter` wrapping existing `t3csv.ts` (`T3MetrcCsvExporter`) and `ComplianceProvider` wrapping existing `t3.ts` (`MetrcT3Provider`).<br>4. Verify all 33 existing test suites pass with zero user-facing changes. |
| **Phase 1: Schema & Dual-Tag Readiness** | **Jan 2027** (MO go-live / specs published) | GrowerIQ tag format, ID type, and Apex PDF/CSV sample received. | 1. Ship additive migration `072_compliance_providers.sql`: multi-provider `metrc_connections` (or `compliance_connections`), `external_system` + `external_id TEXT` across all 7 synced tables, `provider` on sync & telemetry tables.<br>2. Implement `GROWERIQ_TAG_POLICY` and `compositeTagPolicy([METRC_TAG_POLICY, GROWERIQ_TAG_POLICY])` so Proper's vault can scan mixed Metrc + GrowerIQ cases.<br>3. Update `parse-pick-list.ts` prompt/normalizer, `pickList.ts`, and `recorded.ts` for GrowerIQ lot/case identifiers and any Apex column changes.<br>4. Decouple `authorizeManifestRequest` so companies with *any* active compliance connection (not just Metrc/T3) can use PDF parsing, email export, and telemetry. |
| **Phase 2: Manifest Picker Adapter (Read-Only & Export)** | **Feb – Mar 2027** (mid-transition) | Decision gate: Scenario A (`groweriq-t3`) vs Scenario B (`groweriq-direct`), based on T3's actual ship status and GrowerIQ API access. | 1. Implement `GrowerIqT3Provider` (Scenario A) and/or `GrowerIqDirectProvider` (Scenario B) for `checkStatus`, `connect`, and `verifyPackages`.<br>2. Implement GrowerIQ transfer export adapter (T3 GrowerIQ autofill format or GrowerIQ native CSV) and wire provider-aware instructions into `ReviewScreen.tsx` and `send-manifest-email.ts`.<br>3. Support provider-aware `ConnectMetrcGate` / `Settings → Compliance` UI.<br>4. Run read-only reconciliation shadow tests on real Proper Brands MO orders alongside Metrc. |
| **Phase 3: Facility Sync & Live Transfer Submission** | **Mar – Apr 2027** (pre-cutover close) | GrowerIQ sandbox validation + Proper sign-off on Phase 2 reconciliation accuracy. | 1. Wire GrowerIQ into `ComplianceSyncRunner` (15-min background mirror for items, strains, locations, packages, plant batches, harvests, plants) writing `external_system = 'groweriq'` and `external_id`.<br>2. Implement `createTransfer` dry-run validation and director-gated live submission for GrowerIQ.<br>3. Generalize UI badges/labels in `PackageCard`, `PackageDetailModal`, `CreatePackageModal`, `MetrcSyncSection`, and `Reports → Manifest` (`ManifestOutcomes.tsx`) so Metrc and GrowerIQ render accurately side by side. |
| **Phase 4: MO Metrc Decommission & Multi-State Polish** | **May 2027** (120-day transition closes) | Proper completes MO transition off Metrc. | 1. Pause/archive Proper's `metrc-t3` connection (preserving all historical Metrc data and manifests read-only) and switch Proper's picker from composite tag mode to pure `GROWERIQ_TAG_POLICY`.<br>2. Confirm Metrc-state deployments (MD, CO, MI, etc.) remain unaffected on `metrc-t3`.<br>3. Update `CLAUDE.md`, `docs/manifest-t3.md`, `docs/metrc-sync.md`, `docs/handoff-proper-manifest.md`, and `src/components/LandingPage.tsx` to reflect multi-provider compliance support (Metrc + GrowerIQ). |

### 4.5 Immediate Action Checklist (Week 1)

- [ ] **Email T3 (`matt@trackandtrace.tools`)** with Section 4.1 questions (timeline, API/auth parity, `.t3csv` for GrowerIQ, dual-seat billing).
- [ ] **Request GrowerIQ MO integrator documentation & sandbox access** (Section 4.2 questions — especially tag format, barcode symbology, and transfer CSV/API spec).
- [ ] **Schedule 30-min alignment with Proper Brands** (Chris Wade / Brian Larsen) on Section 4.3 (cutover dates per licence, Apex PDF/CSV changes, physical vault labels & scanner hardware).
- [ ] **Monitor `proper.neurocann.app` `Reports → Manifest` telemetry** to establish a baseline of pick volume, reconciliation catch rates, and error categories before the Jan 1 transition begins.
- [ ] **Approve Phase 0 prep PRs** to extract `TagFormatPolicy`, `TransferExportAdapter`, and `ComplianceProvider` boundaries behind existing `metrc-t3` behavior so the codebase is ready to drop in GrowerIQ as soon as specs arrive.
