/**
 * The plain-units credit copy on /pricing (shared/billing/creditEstimates.ts).
 *
 * Run with:
 *     npx vitest run shared/billing/__tests__/creditEstimates.test.ts
 */
import { describe, it, expect } from 'vitest';
import { USAGE_PROFILES, allowanceCovers, describeAllowance, profileByKey, profileCredits, profileMicrocredits, roughCount } from '../creditEstimates';
import { INCLUDED_MONTHLY_MICROCREDITS, MICROCREDITS_PER_CREDIT, microcreditsForSttSeconds, microcreditsForUsage } from '../plans';

describe('creditEstimates', () => {
    it('prices each profile with the same math as the ledger', () => {
        const chat = profileByKey('chat_turn');
        if (!('model' in chat.cost)) throw new Error('chat_turn should be token-priced');
        expect(profileMicrocredits(chat)).toBe(microcreditsForUsage(chat.cost.model, chat.cost.usage));
        expect(profileMicrocredits(profileByKey('voice_hour'))).toBe(microcreditsForSttSeconds(3_600));
        for (const p of USAGE_PROFILES) {
            expect(profileCredits(p)).toBe(Math.ceil(profileMicrocredits(p) / MICROCREDITS_PER_CREDIT));
            expect(profileCredits(p)).toBeGreaterThan(0);
        }
    });

    it('rounds "roughly" figures down to two significant digits', () => {
        expect(roughCount(0)).toBe(0);
        expect(roughCount(7.9)).toBe(7);
        expect(roughCount(176)).toBe(170);
        expect(roughCount(6_249)).toBe(6_200);
    });

    it('never overstates what the allowance covers', () => {
        for (const p of USAGE_PROFILES) {
            const n = allowanceCovers(p);
            expect(n * profileMicrocredits(p)).toBeLessThanOrEqual(INCLUDED_MONTHLY_MICROCREDITS);
            expect(n).toBeGreaterThan(0);
        }
        // A quick question is cheaper than a turn that writes (Haiku vs Sonnet, fewer output tokens).
        expect(allowanceCovers(profileByKey('quick_question'))).toBeGreaterThan(allowanceCovers(profileByKey('chat_turn')));
    });

    it('reads as a sentence that hedges with "roughly"', () => {
        const text = describeAllowance();
        expect(text).toMatch(/^roughly \d[\d,]* quick questions, \d[\d,]* turns that change records or \d+ hours? of voice$/);
        expect(describeAllowance(0)).toBe('roughly 0 quick questions, 0 turns that change records or 0 hours of voice');
    });
});
