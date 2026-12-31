/** Pricing catalog and credit math. Dependency-free (see shared/README.md). */
export const MICROCREDITS_PER_CREDIT = 1_000 as const;
/** Retail value of one credit in USD (display only). */
export const CREDIT_RETAIL_USD = 0.01 as const;
/** Microcredits per retail USD: $1 = 100 credits = 100_000 microcredits. */
export const MICROCREDITS_PER_USD = 100_000 as const;
export const TARGET_MARKUP = 3 as const;
export const MIN_CALL_MICROCREDITS = 100 as const; // 0.1 credit floor per metered call
export const TRIAL_DAYS = 14 as const;
export const TRIAL_MICROCREDITS = 500_000 as const;          // 500 credits
export const INCLUDED_MONTHLY_MICROCREDITS = 1_000_000 as const; // 1,000 credits
/** Monthly allowance for enterprise / grandfathered / internal workspaces billed outside the app. */
export const ENTERPRISE_INCLUDED_MONTHLY_MICROCREDITS = 5_000_000 as const; // 5,000 credits
export const TOPUP_EXPIRY_MONTHS = 12 as const;
export const STALE_RESERVATION_MINUTES = 10 as const;
export const LOW_CREDIT_FRACTION = 0.2 as const;
export const GRACE_PERIOD_DAYS = 7 as const;

export type PlanCode = 'trial' | 'workspace_monthly' | 'workspace_annual' | 'enterprise';
export interface PlanDefinition { code: PlanCode; name: string; priceCents: number; interval: 'month' | 'year' | null; includedMonthlyMicrocredits: number; }
export const PLANS: Record<Exclude<PlanCode, 'trial' | 'enterprise'>, PlanDefinition> = {
  workspace_monthly: { code: 'workspace_monthly', name: 'NeuroCann Operations Workspace', priceCents: 5000, interval: 'month', includedMonthlyMicrocredits: INCLUDED_MONTHLY_MICROCREDITS },
  workspace_annual:  { code: 'workspace_annual',  name: 'NeuroCann Operations Workspace (annual)', priceCents: 50000, interval: 'year', includedMonthlyMicrocredits: INCLUDED_MONTHLY_MICROCREDITS },
};
export const METRC_SEAT = { code: 'metrc_writer_seat', name: 'Compliance Sync Writer Seat', priceCents: 2000, minPriceCents: 1500, maxPriceCents: 2500, maxQuantity: 100 } as const;

export type CreditPackCode = 'pack_25' | 'pack_100' | 'pack_250';
export interface CreditPack { code: CreditPackCode; name: string; priceCents: number; microcredits: number; }
export const CREDIT_PACKS: Record<CreditPackCode, CreditPack> = {
  pack_25:  { code: 'pack_25',  name: 'AI Workflow Credit Pack — 2,500',  priceCents: 2500,  microcredits: 2_500_000 },
  pack_100: { code: 'pack_100', name: 'AI Workflow Credit Pack — 10,500', priceCents: 10000, microcredits: 10_500_000 },
  pack_250: { code: 'pack_250', name: 'AI Workflow Credit Pack — 27,500', priceCents: 25000, microcredits: 27_500_000 },
};

export type AiWorkflow = 'ai_chat' | 'pick_list_parse' | 'invoice_parse' | 'room_schematic' | 'product_match' | 'report_generate' | 'vendor_menu_parse' | 'inbound_menu_parse' | 'voice_stt' | 'sop_import';
export const AI_WORKFLOWS: readonly AiWorkflow[] = ['ai_chat', 'pick_list_parse', 'invoice_parse', 'room_schematic', 'product_match', 'report_generate', 'vendor_menu_parse', 'inbound_menu_parse', 'voice_stt', 'sop_import'];

/** Upfront reservation ceiling per workflow, in microcredits. Calibrate from shadow logs. */
export const RESERVE_CEILINGS: Record<AiWorkflow, number> = {
  ai_chat: 60_000, pick_list_parse: 150_000, invoice_parse: 80_000, room_schematic: 200_000,
  product_match: 150_000, report_generate: 60_000, vendor_menu_parse: 60_000, inbound_menu_parse: 20_000, voice_stt: 30_000,
  sop_import: 150_000,
};

/** USD per million tokens. PLACEHOLDERS — calibrate against the Anthropic price sheet in shadow mode. */
export interface ModelRate { inputPerMTokUsd: number; outputPerMTokUsd: number; cacheReadPerMTokUsd: number; cacheWritePerMTokUsd: number; }
export const MODEL_RATES: Record<string, ModelRate> = {
  'claude-haiku-4-5-20251001': { inputPerMTokUsd: 1,  outputPerMTokUsd: 5,  cacheReadPerMTokUsd: 0.1, cacheWritePerMTokUsd: 1.25 },
  'claude-sonnet-5-5':         { inputPerMTokUsd: 3,  outputPerMTokUsd: 15, cacheReadPerMTokUsd: 0.3, cacheWritePerMTokUsd: 3.75 },
  'claude-opus-5-5':           { inputPerMTokUsd: 15, outputPerMTokUsd: 75, cacheReadPerMTokUsd: 1.5, cacheWritePerMTokUsd: 18.75 },
};
export const DEFAULT_MODEL_RATE: ModelRate = MODEL_RATES['claude-sonnet-5-5'];
export const DEEPGRAM_STT_PER_MINUTE_USD = 0.0077;

export interface TokenUsage { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; }

const ONE_MILLION = 1_000_000;

/**
 * Rate card for a model id. Exact match first, then the longest known id the
 * model name starts with ("claude-sonnet-5-5-2026…" → claude-sonnet-5-5), else
 * the default (Sonnet) rate so an unknown model is never metered for free.
 */
export function rateForModel(model: string | undefined): ModelRate {
  if (!model) return DEFAULT_MODEL_RATE;
  const exact = MODEL_RATES[model];
  if (exact) return exact;
  let best: string | null = null;
  for (const key of Object.keys(MODEL_RATES)) {
    if (model.startsWith(key) && (best === null || key.length > best.length)) best = key;
  }
  return best ? MODEL_RATES[best] : DEFAULT_MODEL_RATE;
}

const nonNegative = (n: number | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);

/** Raw provider cost in USD for a call, before markup. */
export function rawCostUsd(model: string | undefined, usage: TokenUsage): number {
  const rate = rateForModel(model);
  return (
    (nonNegative(usage.inputTokens) * rate.inputPerMTokUsd +
      nonNegative(usage.outputTokens) * rate.outputPerMTokUsd +
      nonNegative(usage.cacheReadTokens) * rate.cacheReadPerMTokUsd +
      nonNegative(usage.cacheWriteTokens) * rate.cacheWritePerMTokUsd) /
    ONE_MILLION
  );
}

/** max(MIN_CALL_MICROCREDITS, ceil(rawUsd * TARGET_MARKUP * MICROCREDITS_PER_USD)) */
export function microcreditsForUsd(rawUsd: number): number {
  const usd = nonNegative(rawUsd);
  return Math.max(MIN_CALL_MICROCREDITS, Math.ceil(usd * TARGET_MARKUP * MICROCREDITS_PER_USD));
}

export function microcreditsForUsage(model: string | undefined, usage: TokenUsage): number {
  return microcreditsForUsd(rawCostUsd(model, usage));
}

export function microcreditsForSttSeconds(seconds: number): number {
  const minutes = nonNegative(seconds) / 60;
  return microcreditsForUsd(minutes * DEEPGRAM_STT_PER_MINUTE_USD);
}

export function sumUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const out: TokenUsage = {
    inputTokens: nonNegative(a.inputTokens) + nonNegative(b.inputTokens),
    outputTokens: nonNegative(a.outputTokens) + nonNegative(b.outputTokens),
  };
  if (a.cacheReadTokens !== undefined || b.cacheReadTokens !== undefined) {
    out.cacheReadTokens = nonNegative(a.cacheReadTokens) + nonNegative(b.cacheReadTokens);
  }
  if (a.cacheWriteTokens !== undefined || b.cacheWriteTokens !== undefined) {
    out.cacheWriteTokens = nonNegative(a.cacheWriteTokens) + nonNegative(b.cacheWriteTokens);
  }
  return out;
}

/** Whole credits with thousands separators; fractional credits keep up to one decimal ("1,000" / "12.5"). */
export function formatCredits(microcredits: number): string {
  const credits = (Number.isFinite(microcredits) ? microcredits : 0) / MICROCREDITS_PER_CREDIT;
  const rounded = Math.round(credits * 10) / 10;
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const whole = Math.floor(abs);
  const tenths = Math.round((abs - whole) * 10);
  const wholeText = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const text = tenths === 0 ? wholeText : `${wholeText}.${tenths}`;
  return negative ? `-${text}` : text;
}

export function microcreditsToRetailUsd(microcredits: number): number {
  return (Number.isFinite(microcredits) ? microcredits : 0) / MICROCREDITS_PER_USD;
}

/** available < LOW_CREDIT_FRACTION * includedMonthly */
export function isLowCredit(available: number, includedMonthly: number): boolean {
  if (!Number.isFinite(includedMonthly) || includedMonthly <= 0) return false;
  return available < LOW_CREDIT_FRACTION * includedMonthly;
}
