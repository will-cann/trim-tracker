/**
 * Credit math in shared/billing/plans.ts: markup + floor rounding, cache-read
 * discount, STT minutes, formatting and the low-credit threshold.
 *
 * Run with:
 *     npx vitest run shared/billing/__tests__/plans.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
    AI_WORKFLOWS,
    CREDIT_PACKS,
    DEEPGRAM_STT_PER_MINUTE_USD,
    DEFAULT_MODEL_RATE,
    INCLUDED_MONTHLY_MICROCREDITS,
    LOW_CREDIT_FRACTION,
    MICROCREDITS_PER_USD,
    MIN_CALL_MICROCREDITS,
    MODEL_RATES,
    PLANS,
    RESERVE_CEILINGS,
    TARGET_MARKUP,
    formatCredits,
    isLowCredit,
    microcreditsForSttSeconds,
    microcreditsForUsage,
    microcreditsForUsd,
    microcreditsToRetailUsd,
    rateForModel,
    rawCostUsd,
    sumUsage,
} from '../plans';

describe('microcreditsForUsd', () => {
    it('applies the floor to free and tiny calls', () => {
        expect(microcreditsForUsd(0)).toBe(MIN_CALL_MICROCREDITS);
        expect(microcreditsForUsd(0.0000001)).toBe(MIN_CALL_MICROCREDITS);
        expect(microcreditsForUsd(-1)).toBe(MIN_CALL_MICROCREDITS);
        expect(microcreditsForUsd(Number.NaN)).toBe(MIN_CALL_MICROCREDITS);
    });

    it('marks up by TARGET_MARKUP and rounds up to a whole microcredit', () => {
        // $0.01 raw → $0.03 retail → 3,000 microcredits (3 credits)
        expect(microcreditsForUsd(0.01)).toBe(0.01 * TARGET_MARKUP * MICROCREDITS_PER_USD);
        // 0.0000041 * 3 * 100_000 = 1.23 → ceil → 2, but floor wins
        expect(microcreditsForUsd(0.0000041)).toBe(MIN_CALL_MICROCREDITS);
        // 0.00041 * 3 * 100_000 = 123 → stays 123
        expect(microcreditsForUsd(0.00041)).toBe(123);
        // non-integer products round up, never down
        expect(microcreditsForUsd(0.000411)).toBe(124);
    });
});

describe('rateForModel', () => {
    it('matches exact ids, dated variants by prefix, and falls back to the default', () => {
        expect(rateForModel('claude-haiku-4-5-20251001')).toBe(MODEL_RATES['claude-haiku-4-5-20251001']);
        expect(rateForModel('claude-sonnet-5-5-20260115')).toBe(MODEL_RATES['claude-sonnet-5-5']);
        expect(rateForModel('claude-opus-5-5-latest')).toBe(MODEL_RATES['claude-opus-5-5']);
        expect(rateForModel('gpt-5')).toBe(DEFAULT_MODEL_RATE);
        expect(rateForModel(undefined)).toBe(DEFAULT_MODEL_RATE);
    });
});

describe('microcreditsForUsage', () => {
    it('prices Haiku 10k in / 1k out', () => {
        const usage = { inputTokens: 10_000, outputTokens: 1_000 };
        // (10k * $1 + 1k * $5) / 1M = $0.015 raw
        expect(rawCostUsd('claude-haiku-4-5-20251001', usage)).toBeCloseTo(0.015, 9);
        // * 3 * 100_000 = 4,500 microcredits (4.5 credits)
        expect(microcreditsForUsage('claude-haiku-4-5-20251001', usage)).toBe(4_500);
    });

    it('charges cache reads less than the same tokens as plain input', () => {
        const plain = microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 50_000, outputTokens: 500 });
        const cached = microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 0, outputTokens: 500, cacheReadTokens: 50_000 });
        expect(cached).toBeLessThan(plain);
        // cache writes cost more than plain input
        const written = microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 0, outputTokens: 500, cacheWriteTokens: 50_000 });
        expect(written).toBeGreaterThan(plain);
    });

    it('costs more on Opus than Sonnet than Haiku for the same usage', () => {
        const usage = { inputTokens: 20_000, outputTokens: 2_000 };
        const haiku = microcreditsForUsage('claude-haiku-4-5-20251001', usage);
        const sonnet = microcreditsForUsage('claude-sonnet-5-5', usage);
        const opus = microcreditsForUsage('claude-opus-5-5', usage);
        expect(haiku).toBeLessThan(sonnet);
        expect(sonnet).toBeLessThan(opus);
    });

    it('ignores missing or negative token counts', () => {
        expect(rawCostUsd('claude-sonnet-5-5', { inputTokens: -5, outputTokens: Number.NaN })).toBe(0);
        expect(microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 0, outputTokens: 0 })).toBe(MIN_CALL_MICROCREDITS);
    });
});

describe('microcreditsForSttSeconds', () => {
    it('meters 90 seconds as 1.5 Deepgram minutes', () => {
        const raw = 1.5 * DEEPGRAM_STT_PER_MINUTE_USD;
        expect(microcreditsForSttSeconds(90)).toBe(Math.max(MIN_CALL_MICROCREDITS, Math.ceil(raw * TARGET_MARKUP * MICROCREDITS_PER_USD)));
        // 1.5 * 0.0077 * 3 * 100_000 = 3,465
        expect(microcreditsForSttSeconds(90)).toBe(3_465);
    });

    it('floors a zero-length session', () => {
        expect(microcreditsForSttSeconds(0)).toBe(MIN_CALL_MICROCREDITS);
    });
});

describe('sumUsage', () => {
    it('adds token fields and keeps cache fields only when one side reports them', () => {
        expect(sumUsage({ inputTokens: 10, outputTokens: 5 }, { inputTokens: 1, outputTokens: 2 })).toEqual({ inputTokens: 11, outputTokens: 7 });
        expect(sumUsage({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 100 }, { inputTokens: 1, outputTokens: 2 }))
            .toEqual({ inputTokens: 11, outputTokens: 7, cacheReadTokens: 100 });
        expect(sumUsage({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 3 }, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 4 }))
            .toEqual({ inputTokens: 0, outputTokens: 0, cacheWriteTokens: 7 });
    });
});

describe('formatCredits / microcreditsToRetailUsd', () => {
    it('formats whole credits with separators and fractional credits to one decimal', () => {
        expect(formatCredits(1_000_000)).toBe('1,000');
        expect(formatCredits(12_500)).toBe('12.5');
        expect(formatCredits(0)).toBe('0');
        expect(formatCredits(999)).toBe('1');
        expect(formatCredits(27_500_000)).toBe('27,500');
        expect(formatCredits(-2_500)).toBe('-2.5');
    });

    it('converts microcredits to retail dollars', () => {
        expect(microcreditsToRetailUsd(100_000)).toBe(1);
        expect(microcreditsToRetailUsd(INCLUDED_MONTHLY_MICROCREDITS)).toBe(10);
        expect(microcreditsToRetailUsd(CREDIT_PACKS.pack_25.microcredits)).toBe(25);
    });
});

describe('isLowCredit', () => {
    it('flags balances under the low-credit fraction of the monthly allowance', () => {
        const threshold = LOW_CREDIT_FRACTION * INCLUDED_MONTHLY_MICROCREDITS;
        expect(isLowCredit(threshold - 1, INCLUDED_MONTHLY_MICROCREDITS)).toBe(true);
        expect(isLowCredit(threshold, INCLUDED_MONTHLY_MICROCREDITS)).toBe(false);
        expect(isLowCredit(0, INCLUDED_MONTHLY_MICROCREDITS)).toBe(true);
        expect(isLowCredit(0, 0)).toBe(false);
    });
});

describe('catalog', () => {
    it('keeps the plan and pack prices from the brief', () => {
        expect(PLANS.workspace_monthly.priceCents).toBe(5000);
        expect(PLANS.workspace_annual.priceCents).toBe(50000);
        expect(CREDIT_PACKS.pack_25).toMatchObject({ priceCents: 2500, microcredits: 2_500_000 });
        expect(CREDIT_PACKS.pack_100).toMatchObject({ priceCents: 10000, microcredits: 10_500_000 });
        expect(CREDIT_PACKS.pack_250).toMatchObject({ priceCents: 25000, microcredits: 27_500_000 });
    });

    it('has a reservation ceiling for every workflow', () => {
        for (const workflow of AI_WORKFLOWS) {
            expect(RESERVE_CEILINGS[workflow]).toBeGreaterThanOrEqual(MIN_CALL_MICROCREDITS);
        }
    });
});
