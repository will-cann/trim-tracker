/**
 * Pre-roll production — the wire contract and pure math shared by the
 * Netlify functions (`ai-parse`, `update-extraction-run`, `utils/productCatalog`)
 * and the app (`PrerollRunSheet`, `FinishRunModal`, `actionExecutor`).
 *
 * A pre-roll run is an ordinary `extraction_runs` row (template = the
 * company's pre-roll SOP) carrying a `spec` JSON (migration 079). Nothing
 * here touches I/O; the yield helpers are the single place each-unit
 * conversions happen so "200 pre-rolls from 150 g" never reads as 133 %.
 */

export type PrerollProduct = 'preroll' | 'preroll_infused';

export const PREROLL_PRODUCTS: readonly PrerollProduct[] = ['preroll', 'preroll_infused'];

export const isPrerollProduct = (name: string | null | undefined): name is PrerollProduct =>
    name === 'preroll' || name === 'preroll_infused';

/** Common cone sizes in grams of flower per unit; the sheet also accepts a custom value. */
export const CONE_SIZES_G = [0.5, 0.75, 1] as const;

/** Default fill weight when neither the spec nor the catalog says otherwise. */
export const DEFAULT_PREROLL_UNIT_WEIGHT_G = 1;

export interface PrerollRunSpec {
    kind: 'preroll';
    product: PrerollProduct;
    /** Grams of ground flower per finished unit (cone size). */
    unitWeightG: number;
    /** `supply_items.id` debited one-per-cone at finish, when the company tracks cones. */
    coneSupplyItemId?: string | null;
    /** Second source (distillate / rosin / kief package) for infused runs; also linked as a run source. */
    infusionPackageId?: string | null;
}

/** Reads a `spec` JSON column defensively; anything that isn't a pre-roll spec yields null. */
export function parsePrerollSpec(raw: unknown): PrerollRunSpec | null {
    if (!raw || typeof raw !== 'object') return null;
    const s = raw as Record<string, unknown>;
    if (s.kind !== 'preroll') return null;
    const unitWeightG = Number(s.unitWeightG);
    const product = isPrerollProduct(s.product as string) ? (s.product as PrerollProduct) : 'preroll';
    return {
        kind: 'preroll',
        product,
        unitWeightG: Number.isFinite(unitWeightG) && unitWeightG > 0 ? unitWeightG : DEFAULT_PREROLL_UNIT_WEIGHT_G,
        coneSupplyItemId: typeof s.coneSupplyItemId === 'string' ? s.coneSupplyItemId : null,
        infusionPackageId: typeof s.infusionPackageId === 'string' ? s.infusionPackageId : null,
    };
}

/** How many units a given amount of flower should make at a cone size (floor — partial cones aren't sold). */
export function plannedUnitCount(totalInputGrams: number, unitWeightG: number): number {
    if (!(totalInputGrams > 0) || !(unitWeightG > 0)) return 0;
    return Math.floor(totalInputGrams / unitWeightG + 1e-9);
}

/** Units that need a cone: everything rolled, including rejects. */
export function conesNeeded(countPacked: number, rejects: number): number {
    const packed = Math.max(0, Math.floor(countPacked || 0));
    const rej = Math.max(0, Math.floor(rejects || 0));
    return packed + rej;
}

export const isGramUnitName = (unit: string | null | undefined): boolean => {
    const u = (unit || 'g').toLowerCase();
    return u === 'g' || u === 'grams' || u === 'gram';
};

export const isEachUnitName = (unit: string | null | undefined): boolean => {
    const u = (unit || '').toLowerCase();
    return u === 'each' || u === 'ea' || u === 'unit' || u === 'units' || u === 'count';
};

export interface YieldInput {
    /** Grams of cannabis input consumed (already converted if the input was counted). */
    inputGrams: number | null | undefined;
    outputQuantity: number | null | undefined;
    /** Unit of the output quantity: 'g', 'each', 'ml', … */
    outputUnit?: string | null;
    /** `product_types.gram_weight` of the output type (grams of input per each-unit). */
    outputGramWeight?: number | null;
}

export interface YieldResult {
    /** Output expressed in grams of input-equivalent, or null when unknown (each-unit with no gram weight). */
    outputGrams: number | null;
    /** (outputGrams / inputGrams) × 100, rounded to 2 dp, or null when it can't be computed honestly. */
    yieldPct: number | null;
    /** For each-unit outputs: actual grams of input per finished unit. */
    gramsPerUnit: number | null;
}

/**
 * Each-unit aware yield. Bulk outputs (g) divide directly. Counted outputs
 * (each) are first converted with the catalog's gram weight, so 280 × 1 g
 * pre-rolls from 300 g of flower is 93.33 %, not 93 "%" of a count. When a
 * counted type has no gram weight the percentage is left null rather than
 * invented; `gramsPerUnit` is still reported because it only needs the count.
 */
export function computeYield(input: YieldInput): YieldResult {
    const inputG = typeof input.inputGrams === 'number' && input.inputGrams > 0 ? input.inputGrams : null;
    const qty = typeof input.outputQuantity === 'number' && input.outputQuantity > 0 ? input.outputQuantity : null;
    if (qty == null) return { outputGrams: null, yieldPct: null, gramsPerUnit: null };

    const counted = isEachUnitName(input.outputUnit);
    if (!counted) {
        const outputGrams = isGramUnitName(input.outputUnit) ? qty : null;
        const yieldPct = outputGrams != null && inputG != null ? round2((outputGrams / inputG) * 100) : null;
        return { outputGrams, yieldPct, gramsPerUnit: null };
    }

    const gw = typeof input.outputGramWeight === 'number' && input.outputGramWeight > 0 ? input.outputGramWeight : null;
    const outputGrams = gw != null ? round2(qty * gw) : null;
    const yieldPct = outputGrams != null && inputG != null ? round2((outputGrams / inputG) * 100) : null;
    const gramsPerUnit = inputG != null ? round2(inputG / qty) : null;
    return { outputGrams, yieldPct, gramsPerUnit };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
