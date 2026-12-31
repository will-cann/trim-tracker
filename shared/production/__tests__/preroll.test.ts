import { describe, it, expect } from 'vitest';
import {
    computeYield,
    conesNeeded,
    isEachUnitName,
    isGramUnitName,
    isPrerollProduct,
    parsePrerollSpec,
    plannedUnitCount,
} from '../preroll';

describe('computeYield — each-unit aware', () => {
    it('divides bulk gram outputs directly', () => {
        expect(computeYield({ inputGrams: 1000, outputQuantity: 55, outputUnit: 'g' })).toEqual({
            outputGrams: 55, yieldPct: 5.5, gramsPerUnit: null,
        });
    });

    it('converts counted outputs through the gram weight (280 × 1 g from 300 g = 93.33 %)', () => {
        const r = computeYield({ inputGrams: 300, outputQuantity: 280, outputUnit: 'each', outputGramWeight: 1 });
        expect(r.outputGrams).toBe(280);
        expect(r.yieldPct).toBe(93.33);
        expect(r.gramsPerUnit).toBe(1.07);
    });

    it('uses the cone size, not the count, so 0.5 g cones never read as 200 %', () => {
        const r = computeYield({ inputGrams: 100, outputQuantity: 190, outputUnit: 'each', outputGramWeight: 0.5 });
        expect(r.yieldPct).toBe(95);
        expect(r.outputGrams).toBe(95);
    });

    it('leaves the percentage null for counted outputs with no gram weight, but still reports g/unit', () => {
        const r = computeYield({ inputGrams: 150, outputQuantity: 200, outputUnit: 'each', outputGramWeight: null });
        expect(r.yieldPct).toBeNull();
        expect(r.outputGrams).toBeNull();
        expect(r.gramsPerUnit).toBe(0.75);
    });

    it('accepts Metrc-style unit names ("Each", "Grams")', () => {
        expect(computeYield({ inputGrams: 100, outputQuantity: 50, outputUnit: 'Grams' }).yieldPct).toBe(50);
        expect(computeYield({ inputGrams: 100, outputQuantity: 100, outputUnit: 'Each', outputGramWeight: 0.5 }).yieldPct).toBe(50);
    });

    it('returns nulls when input or output is missing or zero', () => {
        expect(computeYield({ inputGrams: null, outputQuantity: 10, outputUnit: 'g' })).toEqual({ outputGrams: 10, yieldPct: null, gramsPerUnit: null });
        expect(computeYield({ inputGrams: 100, outputQuantity: 0, outputUnit: 'g' })).toEqual({ outputGrams: null, yieldPct: null, gramsPerUnit: null });
        expect(computeYield({ inputGrams: 0, outputQuantity: 10, outputUnit: 'each', outputGramWeight: 1 }).yieldPct).toBeNull();
    });

    it('does not compute a percentage for ml / tray outputs', () => {
        expect(computeYield({ inputGrams: 100, outputQuantity: 40, outputUnit: 'ml' }).yieldPct).toBeNull();
    });
});

describe('plannedUnitCount / conesNeeded', () => {
    it('floors partial cones', () => {
        expect(plannedUnitCount(300, 1)).toBe(300);
        expect(plannedUnitCount(150, 0.5)).toBe(300);
        expect(plannedUnitCount(100, 0.75)).toBe(133);
        expect(plannedUnitCount(99.9, 1)).toBe(99);
    });

    it('is zero for non-positive inputs', () => {
        expect(plannedUnitCount(0, 1)).toBe(0);
        expect(plannedUnitCount(100, 0)).toBe(0);
        expect(plannedUnitCount(-5, 1)).toBe(0);
    });

    it('counts a cone for every unit rolled, rejects included', () => {
        expect(conesNeeded(187, 6)).toBe(193);
        expect(conesNeeded(187, 0)).toBe(187);
        expect(conesNeeded(187.7, -2)).toBe(187);
    });
});

describe('parsePrerollSpec', () => {
    it('reads a stored spec and defaults missing fields', () => {
        expect(parsePrerollSpec({ kind: 'preroll', product: 'preroll_infused', unitWeightG: '0.5', coneSupplyItemId: 'si-1' })).toEqual({
            kind: 'preroll', product: 'preroll_infused', unitWeightG: 0.5, coneSupplyItemId: 'si-1', infusionPackageId: null,
        });
        expect(parsePrerollSpec({ kind: 'preroll' })).toEqual({
            kind: 'preroll', product: 'preroll', unitWeightG: 1, coneSupplyItemId: null, infusionPackageId: null,
        });
    });

    it('rejects anything that is not a pre-roll spec', () => {
        expect(parsePrerollSpec(null)).toBeNull();
        expect(parsePrerollSpec('preroll')).toBeNull();
        expect(parsePrerollSpec({ kind: 'wash' })).toBeNull();
        expect(parsePrerollSpec({})).toBeNull();
    });
});

describe('unit / product predicates', () => {
    it('recognises gram and each unit spellings', () => {
        expect(isGramUnitName('g')).toBe(true);
        expect(isGramUnitName('Grams')).toBe(true);
        expect(isGramUnitName(undefined)).toBe(true);
        expect(isGramUnitName('each')).toBe(false);
        expect(isEachUnitName('Each')).toBe(true);
        expect(isEachUnitName('ea')).toBe(true);
        expect(isEachUnitName('g')).toBe(false);
        expect(isEachUnitName(null)).toBe(false);
    });

    it('knows the two pre-roll products', () => {
        expect(isPrerollProduct('preroll')).toBe(true);
        expect(isPrerollProduct('preroll_infused')).toBe(true);
        expect(isPrerollProduct('rosin_cart')).toBe(false);
        expect(isPrerollProduct(null)).toBe(false);
    });
});
