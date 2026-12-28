import { describe, it, expect } from 'vitest';
import { parseTagQuery, matchPlantByTag, plantTagCandidates } from '../tagMatch';

const TAG_A = '1A40C030000038B000008955';
const TAG_B = '1A40C030000038B000018955';
const TAG_C = '1A40C030000038B000004321';

const PLANTS = [
    { id: 'p1', label: 'WC-F-001', tag: TAG_A },
    { id: 'p2', label: 'GEL-F-002', tag: TAG_B },
    // Metrc-synced plant: 24-char Metrc tag lives in `label`, `tag` is null.
    { id: 'p3', label: TAG_C, tag: null },
    { id: 'p4', label: 'UNTAGGED-1', tag: null },
];

describe('parseTagQuery', () => {
    it('accepts full 24-char Metrc tags and normalizes case, whitespace, and punctuation', () => {
        expect(parseTagQuery(TAG_A)).toEqual({ kind: 'full', value: TAG_A });
        expect(parseTagQuery(`  ${TAG_A.toLowerCase()} \n`)).toEqual({ kind: 'full', value: TAG_A });
        expect(parseTagQuery('1a40c03-00000-38b00-0008955')).toEqual({ kind: 'full', value: TAG_A });
        expect(parseTagQuery(`TAG: ${TAG_C} (extra)`)).toEqual({ kind: 'full', value: TAG_C });
    });

    it('accepts 4 to 12 trailing digits for manual entry', () => {
        expect(parseTagQuery('8955')).toEqual({ kind: 'suffix', value: '8955' });
        expect(parseTagQuery('  0008955 ')).toEqual({ kind: 'suffix', value: '0008955' });
        expect(parseTagQuery('000000008955')).toEqual({ kind: 'suffix', value: '000000008955' });
    });

    it('rejects empty, too-short, garbled, and non-Metrc input', () => {
        expect(parseTagQuery('')).toEqual({ kind: 'empty', value: '' });
        expect(parseTagQuery('   ')).toEqual({ kind: 'empty', value: '' });
        expect(parseTagQuery('123')).toEqual({ kind: 'invalid', value: '123' });
        expect(parseTagQuery('Wedding Cake')).toEqual({ kind: 'invalid', value: 'WEDDINGCAKE' });
        // Garbled keyboard-wedge read (missing the "4" in 1A4)
        expect(parseTagQuery('1AC030000038B00000895500')).toEqual({ kind: 'invalid', value: '1AC030000038B00000895500' });
        expect(parseTagQuery('https://lucidgreen.io/id/abc123')).toEqual({ kind: 'invalid', value: 'HTTPSLUCIDGREENIOIDABC123' });
    });
});

describe('plantTagCandidates', () => {
    it('extracts normalized candidates from both tag and label without duplicates', () => {
        expect(plantTagCandidates({ id: 'p1', label: 'WC-F-001', tag: ' 1a40c030000038b000008955 ' })).toEqual([
            TAG_A,
            'WCF001',
        ]);
        expect(plantTagCandidates({ id: 'p2', label: TAG_C, tag: TAG_C })).toEqual([TAG_C]);
    });
});

describe('matchPlantByTag', () => {
    it('matches full 24-char Metrc tags against plants.tag and plants.label', () => {
        const hitTag = matchPlantByTag(PLANTS, TAG_A.toLowerCase());
        expect(hitTag).toEqual({ kind: 'match', plant: PLANTS[0], how: 'exact', matchedTag: TAG_A });

        const hitLabel = matchPlantByTag(PLANTS, `  ${TAG_C}  `);
        expect(hitLabel).toEqual({ kind: 'match', plant: PLANTS[2], how: 'exact', matchedTag: TAG_C });
    });

    it('matches unique trailing digits (4–7 digits)', () => {
        expect(matchPlantByTag(PLANTS, '4321')).toEqual({
            kind: 'match',
            plant: PLANTS[2],
            how: 'suffix',
            matchedTag: TAG_C,
        });
        expect(matchPlantByTag(PLANTS, '008955')).toEqual({
            kind: 'match',
            plant: PLANTS[0],
            how: 'suffix',
            matchedTag: TAG_A,
        });
        expect(matchPlantByTag(PLANTS, '18955')).toEqual({
            kind: 'match',
            plant: PLANTS[1],
            how: 'suffix',
            matchedTag: TAG_B,
        });
    });

    it('reports ambiguity when multiple plants share the same trailing digits', () => {
        const res = matchPlantByTag(PLANTS, '8955');
        expect(res).toEqual({
            kind: 'ambiguous',
            query: '8955',
            matches: [PLANTS[0], PLANTS[1]],
        });
    });

    it('returns not-found when no plant matches a valid full tag or suffix', () => {
        expect(matchPlantByTag(PLANTS, '1A40C030000038B000099999')).toEqual({
            kind: 'not-found',
            query: '1A40C030000038B000099999',
            queryKind: 'full',
        });
        expect(matchPlantByTag(PLANTS, '7777')).toEqual({
            kind: 'not-found',
            query: '7777',
            queryKind: 'suffix',
        });
    });

    it('returns invalid for empty or non-Metrc input', () => {
        expect(matchPlantByTag(PLANTS, '  ')).toEqual({ kind: 'invalid', query: '', reason: 'empty' });
        expect(matchPlantByTag(PLANTS, 'not-a-tag')).toEqual({
            kind: 'invalid',
            query: 'NOTATAG',
            reason: 'not-metrc',
        });
    });
});
