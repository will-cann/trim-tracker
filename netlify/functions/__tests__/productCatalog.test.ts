import { describe, it, expect } from 'vitest';
import {
    catalogGramWeight,
    isKnownPackageType,
    knownPackageTypeNames,
    loadProductCatalog,
    packageUnitFor,
    type Queryable,
} from '../utils/productCatalog';

const fakeDb = (rows: Record<string, unknown>[]): Queryable & { calls: unknown[][] } => {
    const calls: unknown[][] = [];
    return {
        calls,
        async query(text: string, params?: unknown[]) {
            calls.push([text, params]);
            return { rows };
        },
    };
};

describe('loadProductCatalog', () => {
    it('scopes the query by company and maps rows', async () => {
        const db = fakeDb([
            { name: 'preroll', display_name: 'Pre-Roll', category: 'finished', default_unit: 'each', is_cannabis: true, gram_weight: '1.00' },
            { name: 'terpenes_botanical', display_name: 'Botanical Terpenes', category: 'additive', default_unit: 'ml', is_cannabis: false, gram_weight: null },
        ]);
        const catalog = await loadProductCatalog(db, 'co-1');
        expect(db.calls[0][1]).toEqual(['co-1']);
        expect(String(db.calls[0][0])).toContain('company_id = $1');
        expect(catalog.get('preroll')).toEqual({ name: 'preroll', displayName: 'Pre-Roll', category: 'finished', defaultUnit: 'each', isCannabis: true, gramWeight: 1 });
        expect(catalog.get('terpenes_botanical')?.isCannabis).toBe(false);
        expect(catalog.get('terpenes_botanical')?.gramWeight).toBeNull();
    });
});

describe('isKnownPackageType', () => {
    it('accepts any active catalog type plus the legacy seven', async () => {
        const catalog = await loadProductCatalog(fakeDb([
            { name: 'preroll', display_name: 'Pre-Roll', category: 'finished', default_unit: 'each', is_cannabis: true, gram_weight: 1 },
        ]), 'co');
        expect(isKnownPackageType(catalog, 'preroll')).toBe(true);
        expect(isKnownPackageType(catalog, 'flower')).toBe(true);
        expect(isKnownPackageType(catalog, 'rosin_cart')).toBe(true);
        expect(isKnownPackageType(catalog, 'gummies')).toBe(false);
        expect(isKnownPackageType(catalog, '')).toBe(false);
    });

    it('still accepts the legacy types when the catalog is empty', async () => {
        const catalog = await loadProductCatalog(fakeDb([]), 'co');
        expect(isKnownPackageType(catalog, 'bubble_hash')).toBe(true);
        expect(isKnownPackageType(catalog, 'preroll')).toBe(false);
        expect(knownPackageTypeNames(catalog)).toContain('flower');
    });
});

describe('packageUnitFor / catalogGramWeight', () => {
    it('maps catalog units onto package units and falls back for legacy types', async () => {
        const catalog = await loadProductCatalog(fakeDb([
            { name: 'preroll', display_name: 'Pre-Roll', category: 'finished', default_unit: 'each', is_cannabis: true, gram_weight: 0.5 },
            { name: 'terpenes_botanical', display_name: 'Terps', category: 'additive', default_unit: 'ml', is_cannabis: false, gram_weight: null },
        ]), 'co');
        expect(packageUnitFor(catalog, 'preroll')).toBe('Each');
        expect(packageUnitFor(catalog, 'terpenes_botanical')).toBe('ml');
        expect(packageUnitFor(catalog, 'flower')).toBe('Grams');
        expect(packageUnitFor(catalog, 'rosin_cart')).toBe('Each');
        expect(catalogGramWeight(catalog, 'preroll')).toBe(0.5);
        expect(catalogGramWeight(catalog, 'flower')).toBeNull();
    });
});
