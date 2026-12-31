import { METRC_SEAT, PLANS, TRIAL_DAYS } from '../../../shared/billing/plans';

export interface FaqItem { q: string; a: string }

const usd = (cents: number) => `$${Math.round(cents / 100)}`;

/**
 * The questions a head grower or ops manager asks before they will put the
 * crew on anything. Shared by the landing page and the pricing page so the
 * answers never drift apart.
 */
export const FRONTLINE_FAQ: readonly FaqItem[] = [
  {
    q: 'Do we pay for every employee?',
    a: `No. The workspace is ${usd(PLANS.workspace_monthly.priceCents)} a month for the facility, and trimmers, growers, lab and harvest techs join at $0 per seat, as many as you have. The only per-person charge is the ${usd(METRC_SEAT.priceCents)} Metrc writer seat, for someone who submits to Metrc under their own login.`,
  },
  {
    q: 'Will my team actually use it?',
    a: 'The crew sees today\u2019s list, taps done, and talks to it with gloves on instead of typing. There is no course: a task looks like a task, a room looks like a room. The person who signs up is usually the one who stops chasing the group chat, and that is what keeps it in use.',
  },
  {
    q: 'Will I be charged when the trial ends?',
    a: `No. We never took a card, so there is nothing to charge. On day ${TRIAL_DAYS} the workspace goes read-only; add a payment method whenever you are ready and editing resumes.`,
  },
  {
    q: 'Can some of my team be free and some paid?',
    a: 'That is the default. Everyone who does the work is free. Only the workspace itself and each named person who writes to Metrc are paid, and you choose who those people are.',
  },
  {
    q: 'What happens to my data after the trial?',
    a: 'It stays put. A lapsed workspace is read-only, nothing is deleted, and you can export it or activate later. Your data is never used to train AI models.',
  },
  {
    q: 'Why not just use ChatGPT?',
    a: 'It has not seen your rooms. NeuroCann answers from your plant map, your health log, your tasks and your Metrc mirror, and it can propose the next action for you to confirm. If your team already lives in ChatGPT or Claude, the same facility tools plug into them through MCP.',
  },
];
