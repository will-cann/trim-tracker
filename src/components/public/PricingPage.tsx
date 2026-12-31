import React, { useState } from 'react';
import { ArrowRight, Check, Minus, Plus, Sparkles, Users } from 'lucide-react';
import { useDocumentHead } from '../../lib/documentHead';
import { PRICING_PATH, demoPath } from '../../lib/publicRouter';
import { useStartTrial } from './useStartTrial';
import {
  CREDIT_PACKS,
  INCLUDED_MONTHLY_MICROCREDITS,
  METRC_SEAT,
  MICROCREDITS_PER_CREDIT,
  PLANS,
  TRIAL_DAYS,
  TRIAL_MICROCREDITS,
  formatCredits,
  type CreditPackCode,
} from '../../../shared/billing/plans';
import { USAGE_PROFILES, allowanceCovers, describeAllowance, profileCredits } from '../../../shared/billing/creditEstimates';
import { FRONTLINE_FAQ, type FaqItem } from './publicFaq';
import { PublicNav } from './PublicNav';
import { PublicFooter } from './PublicFooter';
import { Eyebrow } from './Eyebrow';
import { Reveal } from './Reveal';

/* ─── Calculator ─── */

export type PricingPlanCode = 'workspace_monthly' | 'workspace_annual';

export interface PricingInput {
  planCode: PricingPlanCode;
  metrcSeats: number;
}

export interface PricingQuote {
  planCode: PricingPlanCode;
  metrcSeats: number;
  /** Workspace price per billing interval (month or year). */
  basePerIntervalCents: number;
  /** Workspace price normalised to a month (annual ÷ 12). */
  baseMonthlyCents: number;
  seatMonthlyCents: number;
  /** Workspace + seats, per month. */
  totalMonthlyCents: number;
  /** Total billed per interval: monthly plan → one month, annual → workspace year + 12 months of seats. */
  totalPerIntervalCents: number;
  /** Savings of the annual workspace versus 12 monthly payments. */
  annualSavingsCents: number;
  includedCreditsPerMonth: number;
}

export const MAX_METRC_SEATS = METRC_SEAT.maxQuantity;

export function clampSeats(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_METRC_SEATS, Math.max(0, Math.floor(value)));
}

export function computePricing(input: PricingInput): PricingQuote {
  const plan = PLANS[input.planCode];
  const metrcSeats = clampSeats(input.metrcSeats);
  const annual = plan.interval === 'year';
  const baseMonthlyCents = annual ? Math.round(plan.priceCents / 12) : plan.priceCents;
  const seatMonthlyCents = metrcSeats * METRC_SEAT.priceCents;
  const totalMonthlyCents = baseMonthlyCents + seatMonthlyCents;
  const totalPerIntervalCents = annual ? plan.priceCents + seatMonthlyCents * 12 : totalMonthlyCents;
  const annualSavingsCents = PLANS.workspace_monthly.priceCents * 12 - PLANS.workspace_annual.priceCents;
  return {
    planCode: input.planCode,
    metrcSeats,
    basePerIntervalCents: plan.priceCents,
    baseMonthlyCents,
    seatMonthlyCents,
    totalMonthlyCents,
    totalPerIntervalCents,
    annualSavingsCents,
    includedCreditsPerMonth: plan.includedMonthlyMicrocredits / MICROCREDITS_PER_CREDIT,
  };
}

export function formatUsd(cents: number, { trailingZeros = false }: { trailingZeros?: boolean } = {}): string {
  const dollars = cents / 100;
  const whole = Number.isInteger(dollars) && !trailingZeros;
  return dollars.toLocaleString('en-US', {
    style: 'currency', currency: 'USD',
    minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2,
  });
}

/** Credits per retail dollar for a pack, e.g. 105 for the $100 pack. */
export function packCreditsPerDollar(code: CreditPackCode): number {
  const pack = CREDIT_PACKS[code];
  return (pack.microcredits / MICROCREDITS_PER_CREDIT) / (pack.priceCents / 100);
}

/* ─── Copy ─── */

const INCLUDED = [
  'Plant map, harvests, trim sessions, extraction and packages',
  'Supplies, ordering, SOPs, tasks and reports',
  'Voice weighing on Harvest Day and the AI assistant',
  'Metrc read sync every 15 minutes (BYO T3 key or a writer seat)',
  'NeuroCann inside ChatGPT, claude.ai and Cursor (MCP)',
  'Unlimited floor and task users at $0 per seat',
];

/**
 * What one of each thing costs and how many the monthly allowance covers,
 * derived from the catalog (shared/billing/creditEstimates.ts) so the page
 * cannot drift from the ledger. Rates are placeholders, hence "roughly".
 */
const CREDIT_EXAMPLES = USAGE_PROFILES.map((p) => ({
  label: p.label,
  credits: profileCredits(p),
  perMonth: allowanceCovers(p),
}));

const FAQ: readonly FaqItem[] = [
  ...FRONTLINE_FAQ,
  { q: 'Who needs a Metrc writer seat?', a: 'Reads are included. Writes need a named person with their own Metrc login, so Metrc\u2019s audit trail says who. Today that means transfers; packages and plant moves are next. Everyone else reads the synced mirror for free.' },
  { q: 'What happens when AI credits run out?', a: 'Nothing stops. Every screen, record and report keeps working; only the AI pauses until the monthly reset, a top-up pack or auto-reload. Purchased credits roll over for 12 months.' },
  { q: 'Is there an annual option?', a: `The workspace is ${formatUsd(PLANS.workspace_annual.priceCents)} a year, two months free. Seats and credit packs stay monthly and prorate when they change.` },
];

/* ─── Page ─── */

const PACK_ORDER: CreditPackCode[] = ['pack_25', 'pack_100', 'pack_250'];

export const PricingPage: React.FC = () => {
  const { startTrial: beginTrial, ctaLabelLong: ctaLabel } = useStartTrial();
  const [planCode, setPlanCode] = useState<PricingPlanCode>('workspace_monthly');
  const [metrcSeats, setMetrcSeats] = useState(1);
  const quote = computePricing({ planCode, metrcSeats });
  const annual = planCode === 'workspace_annual';

  useDocumentHead({
    title: 'Pricing — NeuroCann',
    description: `One ${formatUsd(PLANS.workspace_monthly.priceCents)}/month workspace, unlimited free floor users, ${formatUsd(METRC_SEAT.priceCents)} per Metrc writer. Start a ${TRIAL_DAYS}-day trial with no card.`,
    path: PRICING_PATH,
    ogType: 'website',
  });

  const startTrial = () => beginTrial({ planCode, metrcSeats: quote.metrcSeats });

  const seatStep = (delta: number) => setMetrcSeats((s) => clampSeats(s + delta));

  return (
    <div className="min-h-screen bg-white flex flex-col overflow-x-clip">
      <PublicNav variant="solid" active="pricing" />

      <main className="flex-1">
        {/* ─── Hero + calculator ─── */}
        <section className="relative overflow-hidden">
          <div className="absolute top-0 right-0 w-[800px] h-[800px] -translate-y-1/3 translate-x-1/3 pointer-events-none" style={{ background: 'radial-gradient(circle, rgba(59,181,112,0.08) 0%, rgba(59,181,112,0) 65%)' }} />
          <div className="relative max-w-7xl mx-auto px-6 lg:px-8 pt-32 pb-20 lg:pt-40 lg:pb-28 grid lg:grid-cols-[1fr_1.05fr] gap-14 lg:gap-20 items-start">
            <div className="min-w-0">
              <div className="text-emerald-600">
                <Eyebrow accent="bg-emerald-500" label="Pricing" />
              </div>
              <h1 className="text-5xl sm:text-6xl font-black text-gray-900 leading-[1.02] tracking-tight mb-6 hyphens-auto break-words">
                One workspace.<br />Your whole crew.
              </h1>
              <p className="text-lg text-gray-500 leading-relaxed mb-8 max-w-md">
                {formatUsd(PLANS.workspace_monthly.priceCents)} a month for the facility. Every trimmer, grower and tech joins free.
                Pay only for the people who write to Metrc and the AI you actually use.
              </p>
              <ul className="space-y-3.5 mb-10">
                {INCLUDED.map((item) => (
                  <li key={item} className="flex items-start gap-3 text-base text-gray-700">
                    <span className="mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
              <div className="inline-flex items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3">
                <Users className="h-5 w-5 text-emerald-700" strokeWidth={2.5} />
                <div>
                  <p className="text-sm font-bold text-emerald-900">Floor / task users: Free</p>
                  <p className="text-xs text-emerald-800/80">Trimmers, cultivation staff, lab and harvest techs. No per-seat charge, ever.</p>
                </div>
              </div>
            </div>

            {/* Calculator card */}
            <div className="min-w-0 bg-white rounded-2xl border border-gray-100 shadow-xl shadow-gray-900/5 p-6 sm:p-8" data-testid="pricing-calculator">
              <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
                <h2 className="text-lg font-black text-gray-900 tracking-tight">Build your plan</h2>
                <div className="inline-flex rounded-lg border border-gray-200 p-0.5 text-xs font-bold" role="radiogroup" aria-label="Billing interval">
                  <button
                    type="button" role="radio" aria-checked={!annual}
                    onClick={() => setPlanCode('workspace_monthly')}
                    className={`px-3 py-1.5 rounded-md transition-colors ${!annual ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-900'}`}
                  >
                    Monthly
                  </button>
                  <button
                    type="button" role="radio" aria-checked={annual}
                    onClick={() => setPlanCode('workspace_annual')}
                    className={`px-3 py-1.5 rounded-md transition-colors ${annual ? 'bg-gray-900 text-white' : 'text-gray-500 hover:text-gray-900'}`}
                  >
                    Annual <span className={annual ? 'text-emerald-300' : 'text-emerald-600'}>−{formatUsd(quote.annualSavingsCents)}</span>
                  </button>
                </div>
              </div>

              <dl className="divide-y divide-gray-100">
                <div className="flex items-start justify-between gap-4 py-4">
                  <div>
                    <dt className="text-sm font-bold text-gray-900">Operations workspace</dt>
                    <dd className="text-xs text-gray-500 mt-0.5">
                      Everything above · {formatCredits(INCLUDED_MONTHLY_MICROCREDITS)} AI credits a month included
                    </dd>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-sm font-bold text-gray-900">{formatUsd(quote.baseMonthlyCents)}<span className="text-gray-400 font-medium">/mo</span></div>
                    {annual && <div className="text-xs text-gray-400">billed {formatUsd(quote.basePerIntervalCents)}/yr</div>}
                  </div>
                </div>

                <div className="flex items-start justify-between gap-4 py-4">
                  <div>
                    <dt className="text-sm font-bold text-gray-900">Metrc writer seats</dt>
                    <dd className="text-xs text-gray-500 mt-0.5">
                      {formatUsd(METRC_SEAT.priceCents)}/mo per named person. Reads are included; writes need their own Metrc login, so Metrc&apos;s audit trail says who.
                    </dd>
                    <div className="mt-3 inline-flex items-center rounded-lg border border-gray-200">
                      <button type="button" onClick={() => seatStep(-1)} disabled={quote.metrcSeats === 0} aria-label="Fewer Metrc writer seats" className="p-2 text-gray-600 hover:text-gray-900 disabled:opacity-30">
                        <Minus className="h-4 w-4" strokeWidth={2.5} />
                      </button>
                      <input
                        type="number" min={0} max={MAX_METRC_SEATS} inputMode="numeric"
                        aria-label="Metrc writer seats"
                        value={quote.metrcSeats}
                        onChange={(e) => setMetrcSeats(clampSeats(Number(e.target.value)))}
                        className="w-12 text-center text-sm font-bold text-gray-900 tabular-nums border-x border-gray-200 py-1.5 focus:outline-none"
                      />
                      <button type="button" onClick={() => seatStep(1)} disabled={quote.metrcSeats >= MAX_METRC_SEATS} aria-label="More Metrc writer seats" className="p-2 text-gray-600 hover:text-gray-900 disabled:opacity-30">
                        <Plus className="h-4 w-4" strokeWidth={2.5} />
                      </button>
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-sm font-bold text-gray-900" data-testid="seat-subtotal">{formatUsd(quote.seatMonthlyCents)}<span className="text-gray-400 font-medium">/mo</span></div>
                    {quote.metrcSeats === 0 && <div className="text-xs text-gray-400">read-only Metrc · BYO T3 key</div>}
                  </div>
                </div>

                <div className="flex items-start justify-between gap-4 py-4">
                  <div>
                    <dt className="text-sm font-bold text-gray-900">Floor &amp; task users</dt>
                    <dd className="text-xs text-gray-500 mt-0.5">Unlimited · trim, cultivation, lab, harvest</dd>
                  </div>
                  <div className="text-sm font-bold text-emerald-700">Free</div>
                </div>
              </dl>

              <div className="mt-2 rounded-xl bg-gray-50 px-5 py-4 flex items-end justify-between gap-4">
                <div>
                  <p className="text-xs font-bold tracking-wide text-gray-500 uppercase">Your estimate</p>
                  <p className="text-xs text-gray-400 mt-0.5">
                    {annual
                      ? `${formatUsd(quote.totalPerIntervalCents)} for the first year · seats billed monthly`
                      : 'Plus tax where applicable · cancel any time'}
                  </p>
                </div>
                <p className="text-3xl font-black text-gray-900 tabular-nums" data-testid="total-monthly">
                  {formatUsd(quote.totalMonthlyCents)}<span className="text-base text-gray-400 font-bold">/mo</span>
                </p>
              </div>

              <button
                type="button"
                onClick={startTrial}
                className="group mt-5 w-full inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-8 py-4 rounded-xl transition-colors text-sm shadow-lg shadow-emerald-500/20"
              >
                {ctaLabel}
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" strokeWidth={2.5} />
              </button>
              <p className="text-xs text-gray-400 mt-3 text-center">
                {formatCredits(TRIAL_MICROCREDITS)} AI credits to try every workflow. Nothing is charged until you activate.
              </p>
            </div>
          </div>
        </section>

        {/* ─── AI credits ─── */}
        <section className="py-20 lg:py-28 px-6 lg:px-8 bg-gray-50/80 border-y border-gray-100">
          <div className="max-w-7xl mx-auto grid lg:grid-cols-12 gap-12 lg:gap-16 items-start">
            <Reveal className="lg:col-span-5" direction="left">
              <div className="text-amber-600">
                <Eyebrow accent="bg-amber-500" label="AI workflow credits" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-5">
                Pay for the AI<br />you actually use.
              </h2>
              <p className="text-base text-gray-500 leading-relaxed mb-4" data-testid="credit-allowance">
                Every workspace includes {formatCredits(INCLUDED_MONTHLY_MICROCREDITS)} credits a month, about {formatUsd(INCLUDED_MONTHLY_MICROCREDITS / MICROCREDITS_PER_CREDIT)} of AI work.
                That is {describeAllowance()}. One credit is a cent; chat, document parsing, schematic reading and voice all meter the same way, at cost plus a fixed markup.
              </p>
              <p className="text-base text-gray-500 leading-relaxed mb-6">
                Credits are only spent when someone asks the AI to do something. Floor users are free, and completing a task, logging a weight or reading the map never touches a credit. Packs are optional, and the ones you buy roll over for 12 months.
              </p>
              <ul className="space-y-3">
                {CREDIT_EXAMPLES.map((ex) => (
                  <li key={ex.label} className="flex items-center justify-between gap-4 text-sm border-b border-gray-200/70 pb-3">
                    <span className="text-gray-700">{ex.label}</span>
                    <span className="text-right whitespace-nowrap">
                      <span className="font-bold text-gray-900 tabular-nums">≈ {ex.credits} cr</span>
                      <span className="block text-xs text-gray-400 tabular-nums">≈ {ex.perMonth.toLocaleString('en-US')} a month included</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Reveal>
            <Reveal className="lg:col-span-7" delay={150} direction="right">
              <div className="grid sm:grid-cols-3 gap-4">
                {PACK_ORDER.map((code, i) => {
                  const pack = CREDIT_PACKS[code];
                  const perDollar = packCreditsPerDollar(code);
                  const bonus = Math.round((perDollar / 100 - 1) * 100);
                  return (
                    <div key={code} className={`rounded-2xl border p-5 bg-white ${i === 1 ? 'border-emerald-300 shadow-lg shadow-emerald-500/10' : 'border-gray-200'}`}>
                      <p className="text-xs font-bold tracking-wide uppercase text-gray-400">Top-up pack</p>
                      <p className="mt-2 text-3xl font-black text-gray-900 tabular-nums">{formatUsd(pack.priceCents)}</p>
                      <p className="mt-1 text-sm font-bold text-gray-700 tabular-nums">{formatCredits(pack.microcredits)} credits</p>
                      <p className={`mt-1 text-xs font-bold ${bonus > 0 ? 'text-emerald-700' : 'text-gray-400'}`}>
                        {bonus > 0 ? `+${bonus}% bonus credits` : 'Base rate'}
                      </p>
                      <p className="mt-4 text-xs text-gray-500 leading-relaxed">Rolls over for 12 months. Burns after your monthly included credits.</p>
                    </div>
                  );
                })}
              </div>
              <div className="mt-5 flex items-start gap-3 rounded-xl border border-gray-200 bg-white p-4">
                <Sparkles className="h-5 w-5 text-amber-500 flex-none mt-0.5" strokeWidth={2.5} />
                <p className="text-sm text-gray-600 leading-relaxed">
                  <span className="font-bold text-gray-900">Auto-reload</span> tops up a pack of your choice when the balance dips, with a monthly cap you set.
                  Core operations never pause at zero credits — only the AI does.
                </p>
              </div>
            </Reveal>
          </div>
        </section>

        {/* ─── FAQ ─── */}
        <section className="py-20 lg:py-28 px-6 lg:px-8">
          <div className="max-w-5xl mx-auto">
            <Reveal>
              <div className="text-violet-600">
                <Eyebrow accent="bg-violet-500" label="Questions" />
              </div>
              <h2 className="text-4xl sm:text-5xl font-black text-gray-900 tracking-tight mb-12">Straight answers.</h2>
            </Reveal>
            <div className="grid md:grid-cols-2 gap-x-12 gap-y-10">
              {FAQ.map((item, i) => (
                <Reveal key={item.q} delay={i * 80}>
                  <h3 className="text-base font-bold text-gray-900 mb-2">{item.q}</h3>
                  <p className="text-sm text-gray-500 leading-relaxed">{item.a}</p>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* ─── Closing CTA ─── */}
        <section className="py-20 px-6 lg:px-8 bg-gray-950">
          <div className="max-w-4xl mx-auto text-center">
            <h2 className="text-4xl sm:text-5xl font-black text-white tracking-tight mb-5">Start on your floor today.</h2>
            <p className="text-lg text-gray-400 mb-10 max-w-xl mx-auto">
              {TRIAL_DAYS} days, {formatCredits(TRIAL_MICROCREDITS)} AI credits, your whole team. No card until you decide.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
              <button
                type="button"
                onClick={startTrial}
                className="group inline-flex items-center gap-2 bg-emerald-500 hover:bg-emerald-400 text-gray-950 font-bold px-8 py-4 rounded-xl transition-colors text-sm"
              >
                {ctaLabel}
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" strokeWidth={2.5} />
              </button>
              <a href={demoPath('pricing')} className="text-sm font-bold text-gray-300 hover:text-white transition-colors">
                Or book a demo →
              </a>
            </div>
            <p className="text-xs text-gray-600 mt-8">Larger multi-site operators: enterprise terms and invoicing available — book a demo.</p>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
};
