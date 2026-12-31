/**
 * Company product catalog (`product_types`, migration 046) as the single
 * source of truth for which `packages.package_type` values are allowed and
 * what unit they carry. Replaces the literal seven-type arrays that used to
 * live in `create-package.ts`, `record-extraction.ts` and the AI tool schema,
 * which silently shut out every type added after 046 (pre-rolls, edibles,
 * infused distillate, …).
 */

export interface CatalogEntry {
    name: string;
    displayName: string;
    category: 'biomass' | 'intermediate' | 'finished' | 'additive' | string;
    defaultUnit: string;
    isCannabis: boolean;
    gramWeight: number | null;
}

export type ProductCatalog = Map<string, CatalogEntry>;

/** Minimal client shape shared by `pg` pool clients and anything else with `query(text, params)`. */
export interface Queryable {
    query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** The pre-046 closed enum, kept only as a fallback for a company whose catalog seed never ran. */
export const LEGACY_PACKAGE_TYPES: readonly string[] = [
    'flower', 'trim', 'shake', 'fresh_frozen', 'bubble_hash', 'rosin', 'rosin_cart',
];

const LEGACY_UNITS: Record<string, string> = { rosin_cart: 'each' };

export async function loadProductCatalog(db: Queryable, companyId: string): Promise<ProductCatalog> {
    const { rows } = await db.query(
        `SELECT name, display_name, category, default_unit, is_cannabis, gram_weight
         FROM product_types
         WHERE company_id = $1 AND is_active = true`,
        [companyId],
    );
    const catalog: ProductCatalog = new Map();
    for (const r of rows) {
        const name = String(r.name);
        catalog.set(name, {
            name,
            displayName: String(r.display_name ?? name),
            category: String(r.category ?? 'intermediate'),
            defaultUnit: String(r.default_unit ?? 'g'),
            isCannabis: r.is_cannabis !== false,
            gramWeight: r.gram_weight != null && Number.isFinite(Number(r.gram_weight)) ? Number(r.gram_weight) : null,
        });
    }
    return catalog;
}

/** Known when it's in the catalog; the legacy seven always pass so a company whose seed never ran keeps working. */
export function isKnownPackageType(catalog: ProductCatalog, type: string | null | undefined): boolean {
    if (!type) return false;
    return catalog.has(type) || LEGACY_PACKAGE_TYPES.includes(type);
}

/** Human list for error messages. */
export function knownPackageTypeNames(catalog: ProductCatalog): string[] {
    return [...new Set([...catalog.keys(), ...LEGACY_PACKAGE_TYPES])].sort();
}

/**
 * Unit stored on `packages.unit` for a type. Historic rows use 'Grams' /
 * 'Each' (migration 016 default and the old record-extraction), so the
 * catalog's 'g' / 'each' map onto those spellings; other units pass through.
 */
export function packageUnitFor(catalog: ProductCatalog, type: string | null | undefined): string {
    const raw = (type && catalog.get(type)?.defaultUnit) || (type ? LEGACY_UNITS[type] : undefined) || 'g';
    const u = raw.toLowerCase();
    if (u === 'g' || u === 'grams' || u === 'gram') return 'Grams';
    if (u === 'each' || u === 'ea') return 'Each';
    return raw;
}

export const catalogGramWeight = (catalog: ProductCatalog, type: string | null | undefined): number | null =>
    type ? (catalog.get(type)?.gramWeight ?? null) : null;
