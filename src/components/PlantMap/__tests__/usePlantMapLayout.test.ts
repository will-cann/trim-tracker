import { describe, it, expect } from 'vitest';
import { resolvePlantMapLayout } from '../usePlantMapLayout';

describe('resolvePlantMapLayout', () => {
    it('uses narrow screen width by default when no URL override is present', () => {
        expect(resolvePlantMapLayout(true, '')).toBe('mobile');
        expect(resolvePlantMapLayout(false, '')).toBe('desktop');
    });

    it('honors ?layout=phone|mobile|desktop|laptop URL overrides', () => {
        expect(resolvePlantMapLayout(false, '?layout=phone')).toBe('mobile');
        expect(resolvePlantMapLayout(false, '?layout=mobile')).toBe('mobile');
        expect(resolvePlantMapLayout(true, '?layout=desktop')).toBe('desktop');
        expect(resolvePlantMapLayout(true, '?layout=laptop')).toBe('desktop');
    });

    it('ignores unrecognized layout query values', () => {
        expect(resolvePlantMapLayout(true, '?layout=tablet')).toBe('mobile');
        expect(resolvePlantMapLayout(false, '?layout=unknown')).toBe('desktop');
    });
});
