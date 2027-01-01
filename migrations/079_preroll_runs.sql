-- ============================================================================
-- Migration 079: Pre-roll runs
-- ============================================================================
-- Pre-rolls were in the catalog (049) and had a preset SOP (051) but nothing
-- could finish the math: `preroll` had no fill weight, so the planner
-- refused counted targets and per-output supply consumption multiplied by 1,
-- and the preset "Fill Cones" step asked for no check-in, so Finalize opened
-- with a blank quantity. This migration is data plus ONE column:
--
--   1. product_types.gram_weight for preroll / preroll_infused (1 g default —
--      per-run cone size lives on the run's spec, see 4).
--   2. Cone / tube supply items in every company's extraction pool so a run
--      has something to debit. No step_supply_requirements rows are added on
--      purpose: cone size differs per run, so the run's spec names the item
--      and the completion hook debits it once, instead of a template-level
--      requirement firing again on step check-in.
--   3. "Fill Cones" on the two preset pre-roll SOPs requires a count
--      check-in (each), so the count the operator enters pre-fills Finalize.
--   4. extraction_runs.spec JSONB — the per-run pre-roll spec
--      ({ kind:'preroll', product, unitWeightG, coneSupplyItemId,
--      infusionPackageId }; shape in shared/production/preroll.ts).
--      NULL for every non-pre-roll run.
--
-- Run: node scripts/run-migration.mjs migrations/079_preroll_runs.sql
-- ============================================================================

-- 1. Fill weights --------------------------------------------------------
UPDATE product_types
SET gram_weight = 1.0
WHERE name IN ('preroll', 'preroll_infused')
  AND gram_weight IS NULL;

-- Companies whose catalog predates 049 (or was created since) get the two
-- pre-roll rows so the sheet and the AI always have a product to target.
INSERT INTO product_types (company_id, name, display_name, category, default_unit, is_cannabis, sort_order, gram_weight)
SELECT c.id, t.name, t.display_name, 'finished', 'each', true, t.sort_order, 1.0
FROM companies c
CROSS JOIN (VALUES
    ('preroll',         'Pre-Roll',         270),
    ('preroll_infused', 'Infused Pre-Roll', 271)
) AS t(name, display_name, sort_order)
ON CONFLICT (company_id, name) DO NOTHING;

-- 2. Cone supplies (extraction pool) --------------------------------------
INSERT INTO supply_items (company_id, pool_id, name, category, unit, quantity_on_hand, par_level, reorder_qty, vendor_name, unit_cost)
SELECT c.id, sp.id, v.name, 'cones', 'ea', 0, v.par, v.reorder, NULL, v.cost
FROM companies c
JOIN supply_pools sp ON sp.company_id = c.id AND sp.slug = 'extraction'
CROSS JOIN (VALUES
    ('Pre-roll Cones 1g',    500, 1000, 0.08),
    ('Pre-roll Cones 0.5g',  500, 1000, 0.06),
    ('Pre-roll Tubes',       500, 1000, 0.12)
) AS v(name, par, reorder, cost)
WHERE NOT EXISTS (
    SELECT 1 FROM supply_items si
    WHERE si.company_id = c.id AND si.name = v.name
);

-- 3. Count check-in on "Fill Cones" --------------------------------------
UPDATE process_steps ps
SET requires_weight = true,
    weight_unit = 'each'
FROM process_templates pt
WHERE ps.template_id = pt.id
  AND pt.is_preset = true
  AND pt.name IN ('Custom: Pre-Roll Pack', 'Custom: Infused Pre-Rolls')
  AND ps.name = 'Fill Cones'
  AND ps.requires_weight = false;

-- 4. Per-run spec ----------------------------------------------------------
ALTER TABLE extraction_runs
    ADD COLUMN IF NOT EXISTS spec JSONB;

COMMENT ON COLUMN extraction_runs.spec IS
    'Run-kind specific settings. Pre-roll runs: { kind: ''preroll'', product, unitWeightG, coneSupplyItemId, infusionPackageId } (shared/production/preroll.ts). NULL for other runs.';
