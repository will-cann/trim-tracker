/**
 * Pre-roll run support shared by `preroll-run-setup` (the sheet) and
 * `ai-parse` (the `preroll_run` tool).
 *
 * Companies created after migration 051 ran were never seeded with the SOP
 * library or the catalog, so everything here is self-healing: it finds the
 * company's pre-roll template / product / cone supplies and creates the
 * missing pieces on first use instead of failing with "no template".
 * Every query is scoped by company_id.
 */

import type { Queryable } from './productCatalog';
import {
    DEFAULT_PREROLL_UNIT_WEIGHT_G,
    type PrerollProduct,
} from '../../../shared/production/preroll';

export interface PrerollTemplateInfo {
    id: string;
    name: string;
    product: PrerollProduct;
    acceptedInputs: string[];
    steps: Array<{ id: string; stepOrder: number; name: string; requiresWeight: boolean; weightUnit: string | null }>;
}

export interface PrerollProductInfo {
    name: PrerollProduct;
    displayName: string;
    gramWeight: number;
}

export interface ConeSupplyInfo {
    id: string;
    name: string;
    unit: string;
    quantityOnHand: number;
    parLevel: number | null;
    /** Cone size parsed from the item name ("Pre-roll Cones 0.5g" → 0.5), when it has one. */
    sizeG: number | null;
}

export interface PrerollSourcePackage {
    id: string;
    label: string;
    packageType: string;
    strain: string | null;
    quantity: number;
    unit: string;
    licenseNumber: string | null;
}

const PRESET_TEMPLATES: Record<PrerollProduct, {
    name: string;
    description: string;
    acceptedInputs: string[];
    steps: Array<{ name: string; desc: string; input: string; output: string; yield: number; hours: number; handsOn: number; optional?: boolean; requiresWeight?: boolean; weightUnit?: string }>;
}> = {
    preroll: {
        name: 'Custom: Pre-Roll Pack',
        description: 'Grind flower, fill cones, weigh, pack, label. Standard pre-roll production run.',
        acceptedInputs: ['flower', 'shake'],
        steps: [
            { name: 'Grind', desc: 'Mill flower to consistent grind size. Remove stems.', input: 'flower', output: 'flower', yield: 98, hours: 1, handsOn: 1 },
            { name: 'Fill Cones', desc: 'Fill pre-rolled cones to target weight (0.5g or 1g typical).', input: 'flower', output: 'preroll', yield: 96, hours: 3, handsOn: 3, requiresWeight: true, weightUnit: 'each' },
            { name: 'Pack & Label', desc: 'Tamp, twist, label individual pre-rolls. Pack into retail containers.', input: 'preroll', output: 'preroll', yield: 99, hours: 2, handsOn: 2 },
        ],
    },
    preroll_infused: {
        name: 'Custom: Infused Pre-Rolls',
        description: 'Pre-rolls infused with distillate or rosin and dusted with kief for higher potency.',
        acceptedInputs: ['flower', 'shake', 'rosin', 'bubble_hash', 'distillate', 'kief'],
        steps: [
            { name: 'Grind', desc: 'Mill flower to consistent size.', input: 'flower', output: 'flower', yield: 98, hours: 1, handsOn: 1 },
            { name: 'Fill Cones', desc: 'Fill pre-rolled cones to target weight.', input: 'flower', output: 'preroll', yield: 96, hours: 3, handsOn: 3, requiresWeight: true, weightUnit: 'each' },
            { name: 'Infuse', desc: 'Apply distillate, rosin, or other concentrate to the outside of the cone or mixed into the grind.', input: 'preroll', output: 'preroll_infused', yield: 99, hours: 2, handsOn: 2 },
            { name: 'Dust with Kief', desc: 'Roll infused pre-roll in kief for extra potency and visual appeal.', input: 'preroll_infused', output: 'preroll_infused', yield: 99, hours: 1, handsOn: 1, optional: true },
            { name: 'Package', desc: 'Label, box, compliance check.', input: 'preroll_infused', output: 'preroll_infused', yield: 100, hours: 1, handsOn: 1 },
        ],
    },
};

const PRODUCT_DISPLAY: Record<PrerollProduct, { displayName: string; sortOrder: number }> = {
    preroll: { displayName: 'Pre-Roll', sortOrder: 270 },
    preroll_infused: { displayName: 'Infused Pre-Roll', sortOrder: 271 },
};

const num = (v: unknown): number => {
    const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
    return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (v == null ? '' : String(v));
const strOrNull = (v: unknown): string | null => (v == null || v === '' ? null : String(v));

async function loadTemplate(db: Queryable, companyId: string, product: PrerollProduct): Promise<PrerollTemplateInfo | null> {
    // Prefer an active template that produces the product (operators may have renamed or
    // cloned the preset); fall back to the preset name for catalogs where producible_outputs is empty.
    const { rows } = await db.query(
        `SELECT id, name, accepted_inputs
         FROM process_templates
         WHERE company_id = $1
           AND is_active = true
           AND COALESCE(domain, 'extraction') = 'extraction'
           AND ($2 = ANY(COALESCE(producible_outputs, '{}')) OR name = $3)
         ORDER BY ($2 = ANY(COALESCE(producible_outputs, '{}'))) DESC, is_preset DESC, created_at ASC
         LIMIT 1`,
        [companyId, product, PRESET_TEMPLATES[product].name]
    );
    const t = rows[0];
    if (!t) return null;
    const { rows: stepRows } = await db.query(
        `SELECT id, step_order, name, requires_weight, weight_unit
         FROM process_steps WHERE template_id = $1 ORDER BY step_order ASC`,
        [t.id]
    );
    return {
        id: str(t.id),
        name: str(t.name),
        product,
        acceptedInputs: Array.isArray(t.accepted_inputs) ? (t.accepted_inputs as string[]) : [],
        steps: stepRows.map(s => ({
            id: str(s.id),
            stepOrder: num(s.step_order),
            name: str(s.name),
            requiresWeight: !!s.requires_weight,
            weightUnit: strOrNull(s.weight_unit),
        })),
    };
}

/** Finds the company's pre-roll SOP, seeding the preset when the company has none. */
export async function ensurePrerollTemplate(db: Queryable, companyId: string, product: PrerollProduct): Promise<PrerollTemplateInfo> {
    const existing = await loadTemplate(db, companyId, product);
    if (existing) return existing;

    const preset = PRESET_TEMPLATES[product];
    const { rows: [tmpl] } = await db.query(
        `INSERT INTO process_templates
            (company_id, name, description, process_type, accepted_inputs, producible_outputs, standard_batch_size_g, is_preset, domain)
         VALUES ($1, $2, $3, 'custom', $4, $5, 500, true, 'extraction')
         RETURNING id`,
        [companyId, preset.name, preset.description, preset.acceptedInputs, [product]]
    );
    let order = 1;
    for (const s of preset.steps) {
        await db.query(
            `INSERT INTO process_steps
                (template_id, step_order, name, description, input_type, output_type,
                 expected_yield_pct, est_duration_hours, est_hands_on_hours, is_optional, requires_weight, weight_unit)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [tmpl.id, order++, s.name, s.desc, s.input, s.output, s.yield, s.hours, s.handsOn, !!s.optional, !!s.requiresWeight, s.weightUnit || null]
        );
    }
    const created = await loadTemplate(db, companyId, product);
    if (!created) throw new Error('Pre-roll template could not be created');
    return created;
}

/** Returns the pre-roll catalog entries, inserting them (1 g fill weight) when missing. */
export async function ensurePrerollProducts(db: Queryable, companyId: string): Promise<PrerollProductInfo[]> {
    const out: PrerollProductInfo[] = [];
    for (const name of ['preroll', 'preroll_infused'] as PrerollProduct[]) {
        const meta = PRODUCT_DISPLAY[name];
        const { rows } = await db.query(
            `INSERT INTO product_types (company_id, name, display_name, category, default_unit, is_cannabis, sort_order, gram_weight)
             VALUES ($1, $2, $3, 'finished', 'each', true, $4, $5)
             ON CONFLICT (company_id, name) DO UPDATE
                 SET gram_weight = COALESCE(product_types.gram_weight, EXCLUDED.gram_weight),
                     is_active = true
             RETURNING name, display_name, gram_weight`,
            [companyId, name, meta.displayName, meta.sortOrder, DEFAULT_PREROLL_UNIT_WEIGHT_G]
        );
        const r = rows[0];
        out.push({
            name,
            displayName: strOrNull(r?.display_name) || meta.displayName,
            gramWeight: num(r?.gram_weight) || DEFAULT_PREROLL_UNIT_WEIGHT_G,
        });
    }
    return out;
}

const parseSizeG = (name: string): number | null => {
    const m = /(\d+(?:\.\d+)?)\s*g\b/i.exec(name);
    if (!m) return null;
    const n = parseFloat(m[1]);
    return Number.isFinite(n) && n > 0 && n <= 5 ? n : null;
};

/** Cone / tube supply items the run can debit; seeds the three defaults when the company has none. */
export async function ensureConeSupplies(db: Queryable, companyId: string): Promise<ConeSupplyInfo[]> {
    const select = async () => {
        const { rows } = await db.query(
            `SELECT id, name, unit, quantity_on_hand, par_level
             FROM supply_items
             WHERE company_id = $1 AND is_active = true
               AND (category = 'cones' OR name ILIKE '%cone%' OR name ILIKE '%pre-roll%' OR name ILIKE '%preroll%')
             ORDER BY name ASC`,
            [companyId]
        );
        return rows.map((r): ConeSupplyInfo => ({
            id: str(r.id),
            name: str(r.name),
            unit: strOrNull(r.unit) || 'ea',
            quantityOnHand: num(r.quantity_on_hand),
            parLevel: r.par_level == null ? null : num(r.par_level),
            sizeG: parseSizeG(str(r.name)),
        }));
    };

    const found = await select();
    if (found.length > 0) return found;

    const { rows: [pool] } = await db.query(
        `INSERT INTO supply_pools (company_id, slug, label)
         VALUES ($1, 'extraction', 'Extraction')
         ON CONFLICT (company_id, slug) DO UPDATE SET label = supply_pools.label
         RETURNING id`,
        [companyId]
    );
    const defaults: Array<[string, number]> = [['Pre-roll Cones 1g', 0.08], ['Pre-roll Cones 0.5g', 0.06], ['Pre-roll Tubes', 0.12]];
    for (const [name, cost] of defaults) {
        await db.query(
            `INSERT INTO supply_items (company_id, pool_id, name, category, unit, quantity_on_hand, par_level, reorder_qty, unit_cost)
             SELECT $1, $2, $3, 'cones', 'ea', 0, 500, 1000, $4
             WHERE NOT EXISTS (SELECT 1 FROM supply_items WHERE company_id = $1 AND name = $3)`,
            [companyId, pool.id, name, cost]
        );
    }
    return select();
}

/** Picks the cone item whose size matches the run's cone size, else the first cone item. */
export function pickConeSupply(items: ConeSupplyInfo[], unitWeightG: number): ConeSupplyInfo | null {
    const cones = items.filter(i => /cone/i.test(i.name));
    const exact = cones.find(i => i.sizeG != null && Math.abs(i.sizeG - unitWeightG) < 1e-6);
    return exact || cones[0] || null;
}

/** Active flower / shake packages with something left in them — the material a pre-roll run grinds. */
export async function loadPrerollSourcePackages(db: Queryable, companyId: string, types: string[] = ['flower', 'shake']): Promise<PrerollSourcePackage[]> {
    const { rows } = await db.query(
        `SELECT id, label, package_type, strain, quantity, unit, license_number
         FROM packages
         WHERE company_id = $1
           AND status = 'active'
           AND quantity > 0
           AND package_type = ANY($2)
         ORDER BY strain ASC NULLS LAST, packaged_date DESC NULLS LAST, created_at DESC
         LIMIT 200`,
        [companyId, types]
    );
    return rows.map((r): PrerollSourcePackage => ({
        id: str(r.id),
        label: str(r.label),
        packageType: str(r.package_type),
        strain: strOrNull(r.strain),
        quantity: num(r.quantity),
        unit: strOrNull(r.unit) || 'Grams',
        licenseNumber: strOrNull(r.license_number),
    }));
}

/** Pre-roll runs that are still open (planned / active), newest first. */
export async function loadOpenPrerollRuns(db: Queryable, companyId: string) {
    const { rows } = await db.query(
        `SELECT r.id, r.name, r.strain, r.status, r.target_product, r.spec, r.started_at, r.created_at,
                COALESCE(SUM(s.quantity_used), 0) AS input_grams,
                COUNT(s.package_id) AS source_count,
                (SELECT st.id FROM extraction_run_steps st
                 WHERE st.run_id = r.id AND LOWER(st.name) LIKE '%cone%'
                 ORDER BY st.step_order ASC LIMIT 1) AS fill_step_id
         FROM extraction_runs r
         LEFT JOIN extraction_run_sources s ON s.run_id = r.id
         WHERE r.company_id = $1
           AND r.status IN ('planned', 'active')
           AND r.spec->>'kind' = 'preroll'
         GROUP BY r.id
         ORDER BY r.created_at DESC
         LIMIT 20`,
        [companyId]
    );
    return rows.map(r => ({
        id: str(r.id),
        name: str(r.name),
        strain: strOrNull(r.strain),
        status: str(r.status),
        targetProduct: strOrNull(r.target_product),
        spec: r.spec ?? null,
        startedAt: r.started_at ?? null,
        createdAt: r.created_at ?? null,
        inputGrams: num(r.input_grams),
        sourceCount: num(r.source_count),
        fillStepId: strOrNull(r.fill_step_id),
    }));
}
