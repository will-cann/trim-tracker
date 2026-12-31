/**
 * What the AI credits in the catalog buy, in units a grower can picture.
 *
 * The public pricing page says "1,000 credits is roughly N questions a month".
 * Those numbers are derived here from `MODEL_RATES`, `TARGET_MARKUP` and the
 * Deepgram rate via the same `microcreditsForUsage` / `microcreditsForSttSeconds`
 * the ledger uses, so the copy moves when the catalog moves instead of going
 * stale. The token counts per workflow are typical-shape assumptions
 * (`USAGE_PROFILES`), not measurements; calibrate them from shadow logs.
 *
 * `MODEL_RATES` is still marked as placeholders in plans.ts, so every consumer
 * should phrase these as "roughly".
 */
import {
    INCLUDED_MONTHLY_MICROCREDITS,
    MICROCREDITS_PER_CREDIT,
    microcreditsForSttSeconds,
    microcreditsForUsage,
    type TokenUsage,
} from './plans';

export type UsageProfileKey = 'quick_question' | 'chat_turn' | 'voice_hour';

export interface UsageProfile {
    key: UsageProfileKey;
    /** Singular / plural nouns for sentences ("roughly 600 quick questions"). */
    noun: [singular: string, plural: string];
    /** One-line description for the examples table. */
    label: string;
    /** Either a model + token shape, or seconds of speech-to-text. */
    cost: { model: string; usage: TokenUsage } | { sttSeconds: number };
}

/**
 * Typical shapes. Chat carries the ~18k-token system prompt as a cache read on
 * every turn (ai-parse marks the prompt and tool list `cache_control`); a quick
 * lookup is routed to Haiku, anything that writes goes to Sonnet.
 */
export const USAGE_PROFILES: readonly UsageProfile[] = [
    {
        key: 'quick_question',
        noun: ['quick question', 'quick questions'],
        label: 'A quick question ("What\u2019s overdue in Flower 1?")',
        cost: { model: 'claude-haiku-4-5-20251001', usage: { inputTokens: 2_000, outputTokens: 300, cacheReadTokens: 18_000 } },
    },
    {
        key: 'chat_turn',
        noun: ['turn that changes a record', 'turns that change records'],
        label: 'A turn that proposes an action (a move, a task, a weight)',
        cost: { model: 'claude-sonnet-5-5', usage: { inputTokens: 2_000, outputTokens: 500, cacheReadTokens: 18_000 } },
    },
    {
        key: 'voice_hour',
        noun: ['hour of voice', 'hours of voice'],
        label: 'An hour of voice transcription on the floor',
        cost: { sttSeconds: 3_600 },
    },
];

/** Microcredits one instance of a profile costs under the current catalog. */
export function profileMicrocredits(profile: UsageProfile): number {
    return 'sttSeconds' in profile.cost
        ? microcreditsForSttSeconds(profile.cost.sttSeconds)
        : microcreditsForUsage(profile.cost.model, profile.cost.usage);
}

/** Whole credits for one instance of a profile (rounded up so the copy never undersells the cost). */
export function profileCredits(profile: UsageProfile): number {
    return Math.ceil(profileMicrocredits(profile) / MICROCREDITS_PER_CREDIT);
}

/** Round to a figure you could say out loud: 2 significant digits, floored so "roughly N" is never an overstatement. */
export function roughCount(n: number): number {
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n < 10) return Math.floor(n);
    const magnitude = 10 ** (Math.floor(Math.log10(n)) - 1);
    return Math.floor(n / magnitude) * magnitude;
}

/** How many of a profile an allowance covers, rounded with `roughCount`. */
export function allowanceCovers(profile: UsageProfile, allowanceMicrocredits = INCLUDED_MONTHLY_MICROCREDITS): number {
    const each = profileMicrocredits(profile);
    return each > 0 ? roughCount(allowanceMicrocredits / each) : 0;
}

export function profileByKey(key: UsageProfileKey): UsageProfile {
    const found = USAGE_PROFILES.find((p) => p.key === key);
    if (!found) throw new Error(`Unknown usage profile: ${key}`);
    return found;
}

const formatInt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * "roughly 600 quick questions, 170 turns that change records or 7 hours of voice"
 * for an allowance. Always prefixed with "roughly": the rates are placeholders.
 */
export function describeAllowance(allowanceMicrocredits = INCLUDED_MONTHLY_MICROCREDITS): string {
    const parts = USAGE_PROFILES.map((p) => {
        const n = allowanceCovers(p, allowanceMicrocredits);
        return `${formatInt(n)} ${n === 1 ? p.noun[0] : p.noun[1]}`;
    });
    const last = parts.pop();
    return `roughly ${parts.join(', ')} or ${last}`;
}
