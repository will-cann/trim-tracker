# shared/

Types and constants shared between the website (`src/`), Netlify functions, and the growth server (`growth/`). Both sides import these files with relative paths, so they compile into each bundle. There's no package to publish.

Rules, so every consumer can import them:
- No runtime dependencies and no imports from outside `shared/`.
- No Node or DOM APIs. Plain TypeScript only: types, `as const` data, pure functions.
- Use `import type` for type-only imports (the app compiles with `verbatimModuleSyntax`).

| File | Used by |
|------|---------|
| `growth/demoRequest.ts` | `src/lib/demoRequest.ts`, `src/components/public/DemoRequestPage.tsx`, `growth/src/demoRequest.ts` |
| `manifest/t3.ts` | `src/manifest/lib/t3api.ts`, `src/manifest/lib/reconcile.ts`, `netlify/functions/t3-*.ts`, `netlify/functions/utils/t3*.ts` |
| `plantMap/*` | `src/types/plantMap.ts` (re-exports), `src/components/PlantMap/*`, `netlify/functions/utils/plantMap.ts`, `netlify/functions/plant-health-events.ts`, `netlify/functions/import-room-sheet.ts`, `netlify/functions/ai-parse.ts` |
| `billing/*` (`plans.ts` catalog + credit math, `types.ts` wire DTOs) | `src/services/billingApi.ts`, `src/contexts/BillingContext.tsx`, `src/components/public/PricingPage.tsx`, `src/components/settings/BillingSection.tsx`, `src/components/TrialBanner.tsx`, `netlify/functions/utils/billingStore.ts`, `utils/billing.ts`, `utils/billingCron.ts`, `utils/aiCredits.ts`, `utils/metrcAuthz.ts`, `utils/payments/*`, `netlify/functions/billing-*.ts` |
| `sop/*` (`schema.ts` content model + validation + publish rules, `access.ts` who may edit, `types.ts` wire DTOs, `text.ts` plain-text render) | `src/components/SOPs/*`, `src/services/apiService.ts`, `netlify/functions/sops.ts`, `netlify/functions/import-sop.ts`, `netlify/functions/utils/sops.ts` |
| `rbac/readMatrix.ts` | `netlify/functions/utils/readScope.ts`, `get-packages.ts`, `get-plant-map.ts`, `get-harvests.ts`, `get-rooms.ts`, `get-extraction-logs.ts`, `get-manifest-analytics.ts` (and any UI that wants to hide unreadable views) |
