/**
 * Public landing page — hero, self-serve CTA, pillar sections and METRC framing.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/LandingPage.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';

const auth = vi.hoisted(() => ({
  user: null as null | { id: string; email: string },
  signup: vi.fn(),
  login: vi.fn(),
}));
vi.mock('../../contexts/authContext', () => ({
  useAuth: () => ({ user: auth.user, loading: false, login: auth.login, signup: auth.signup, logout: vi.fn(), getToken: async () => null }),
}));

import { LandingPage } from '../LandingPage';
import { readTrialIntent } from '../../services/billingApi';

beforeAll(() => {
  // jsdom has no IntersectionObserver; Reveal renders visible when it is missing.
  vi.stubGlobal('IntersectionObserver', undefined);
});

beforeEach(() => {
  auth.user = null;
  auth.signup.mockReset();
  auth.login.mockReset();
  sessionStorage.clear();
});

afterEach(() => cleanup());

const HERO_SUBHEAD =
  'Every cycle planned, every task with a name on it, every harvest on the record. '
  + 'Fewer plants lost and fewer hours spent chasing means more of what you grow reaches the scale. '
  + 'And when a room underperforms, you can ask why — out loud — and get an answer from your own data.';

/** Words the positioning sweep bans from any headline. "connected" only counts as an adjective for the product. */
const BANNED_IN_HEADLINES = /\b(platform|connected|seamless(ly)?|streamlines?d?|all-in-one|single source of truth|elevates?|supercharges?|seed[- ]to[- ]sale)\b/i;

const normalize = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();

describe('LandingPage hero', () => {
  it('leads with the locked headline and subhead at full opacity', () => {
    render(<LandingPage />);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(normalize(h1.textContent)).toBe('Grow better. Grow revenue. Know why.');
    expect(h1.getAttribute('style')).toBeNull();
    const accent = h1.querySelector('.text-emerald-600');
    expect(normalize(accent?.textContent ?? '')).toBe('Know why.');
    const subhead = h1.nextElementSibling as HTMLElement;
    expect(normalize(subhead.textContent)).toBe(HERO_SUBHEAD);
  });

  it('speaks to the grower in the eyebrow rather than naming a category', () => {
    render(<LandingPage />);
    const h1 = screen.getByRole('heading', { level: 1 });
    const eyebrow = normalize(h1.previousElementSibling?.textContent ?? '');
    expect(eyebrow).toMatch(/cultivators/i);
    expect(eyebrow).not.toMatch(BANNED_IN_HEADLINES);
  });

  it('makes the free trial the primary CTA and keeps the demo as secondary', () => {
    render(<LandingPage />);
    const trialButtons = screen.getAllByRole('button', { name: /Start 14-day free trial — no card needed/ });
    expect(trialButtons.length).toBeGreaterThanOrEqual(2);
    const demoLinks = screen.getAllByRole('link', { name: /Book a demo/ });
    expect(demoLinks[0].getAttribute('href')).toContain('/demo');
    expect(screen.getByText(/14-day trial, no card/)).toBeTruthy();
    expect(screen.getByText(/Unlimited free floor users/)).toBeTruthy();
    expect(screen.getByText('Cancel anytime')).toBeTruthy();
  });

  it('starts the trial through Auth0 sign-up and records the default intent', () => {
    render(<LandingPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /Start 14-day free trial/ })[0]);
    expect(auth.signup).toHaveBeenCalledTimes(1);
    expect(readTrialIntent()).toMatchObject({ planCode: 'workspace_monthly', metrcSeats: 0 });
  });

  it('sends a signed-in visitor to the app instead of sign-up', () => {
    auth.user = { id: 'u1', email: 'grower@example.com' };
    render(<LandingPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /Open your workspace/ })[0]);
    expect(auth.signup).not.toHaveBeenCalled();
  });
});

describe('LandingPage sections', () => {
  it('puts the conversational AI section first after the hero, with the specific answer and the leash', () => {
    const { container } = render(<LandingPage />);
    const sections = Array.from(container.querySelectorAll('section'));
    expect(sections[0].querySelector('h1')).toBeTruthy();
    expect(sections[1].id).toBe('ai');
    const ai = sections[1];
    expect(within(ai).getByRole('heading', { name: /Ask the facility/ })).toBeTruthy();
    expect(ai.textContent).toMatch(/Flower 2 has had 3 bud rot events on the same bench since the flip/);
    expect(within(ai).getByTestId('ai-proposed-action').textContent).toMatch(/Move Plants/);
    expect(within(ai).getByRole('button', { name: /Confirm/ })).toBeTruthy();
    const controls = within(ai).getByTestId('ai-controls').textContent!;
    for (const fact of ['Reads freely', 'Writes only after you confirm', 'Every action logged', 'Your data is not used to train models']) {
      expect(controls).toContain(fact);
    }
    expect(ai.textContent).toMatch(/Why not just ChatGPT\?\s*It hasn't seen your rooms\./);
  });

  it('has an anchored section for each pillar', () => {
    render(<LandingPage />);
    expect(screen.getByRole('heading', { name: /shouldn't live in one person's head/ }).closest('section')?.id).toBe('platform');
    expect(screen.getByRole('heading', { name: /See the wet corner before it costs you the room/ }).closest('section')?.id).toBe('cultivation');
    expect(screen.getByRole('heading', { name: /Write it once\.\s*Run it every cycle\./ }).closest('section')?.id).toBe('sops');
    expect(screen.getByRole('heading', { name: /Every task has a name, a due day/ }).closest('section')?.id).toBe('tasks');
    expect(screen.getByRole('heading', { name: /Synced today\.\s*You still press send\./ }).closest('section')?.id).toBe('metrc');
    expect(screen.getByRole('heading', { name: /For the person who keeps the place running/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /On your floor\s*this afternoon/ }).closest('section')?.id).toBe('how-it-works');
    expect(screen.getByText(/Pick one room\./)).toBeTruthy();
  });

  it('keeps every headline out of the category vocabulary', () => {
    render(<LandingPage />);
    const headings = [...screen.getAllByRole('heading', { level: 1 }), ...screen.getAllByRole('heading', { level: 2 })];
    expect(headings.length).toBeGreaterThan(8);
    for (const h of headings) {
      expect(normalize(h.textContent), `headline "${normalize(h.textContent)}"`).not.toMatch(BANNED_IN_HEADLINES);
    }
  });

  it('frames tasks for both the manager and the crew and shows a question per persona', () => {
    render(<LandingPage />);
    const sides = screen.getByTestId('tasks-two-sides').textContent!;
    expect(sides).toMatch(/You.*without walking the rooms/);
    expect(sides).toMatch(/Crew.*tap done/);
    expect(screen.getByText(/Who hasn’t done the IPM walk this week\?/)).toBeTruthy();
  });

  it('does not claim that cultivation SOPs auto-generate tasks today', () => {
    const { container } = render(<LandingPage />);
    const body = container.textContent ?? '';
    expect(body).not.toMatch(/auto-generat/i);
    expect(body).not.toMatch(/generates? (all )?tasks automatically/i);
    expect(body).not.toMatch(/SOP (creates|schedules|assigns|dispatches) (the )?tasks/i);
    // The SOP section describes the calendar builder, not dispatch.
    const sops = container.querySelector('section#sops')!;
    expect(sops.textContent).toMatch(/calendar/);
    expect(sops.textContent).toMatch(/recurring events/);
    expect(sops.textContent).toMatch(/critical steps/);
    expect(sops.textContent).not.toMatch(/\btasks?\b/i);
    const roadmap = screen.getByText('SOP launches that schedule the week');
    expect(roadmap.parentElement?.textContent).toMatch(/Soon/);
  });

  it('answers the frontline questions in the FAQ', () => {
    render(<LandingPage />);
    for (const q of ['Do we pay for every employee?', 'Will my team actually use it?', 'Will I be charged when the trial ends?', 'Can some of my team be free and some paid?', 'What happens to my data after the trial?', 'Why not just use ChatGPT?']) {
      expect(screen.getByRole('heading', { name: q })).toBeTruthy();
    }
  });

  it('shows the pricing summary from the shared plan catalog and links to /pricing', () => {
    render(<LandingPage />);
    const pricing = screen.getByText(/for the facility\./).closest('div')!;
    expect(pricing.textContent).toMatch(/\$50/);
    expect(pricing.textContent).toMatch(/Floor users free/);
    expect(screen.getByRole('link', { name: /See pricing/ }).getAttribute('href')).toBe('/pricing');
  });
});

describe('LandingPage METRC section', () => {
  it('presents METRC as available via T3 with synced and reviewed columns', () => {
    render(<LandingPage />);
    const heading = screen.getByRole('heading', { name: /Synced today\.\s*You still press send\./ });
    const section = heading.closest('section')!;
    expect(section.id).toBe('metrc');
    expect(section.textContent).toMatch(/Track & Trace Tools \(T3\)/);
    expect(section.textContent).toMatch(/every 15 minutes/);

    const synced = within(section).getByRole('heading', { level: 3, name: 'Synced today' }).closest('div')!.parentElement!;
    expect(synced.textContent).toMatch(/Packages/);
    expect(synced.textContent).toMatch(/Plants and plant batches/);
    expect(synced.textContent).toMatch(/Harvests/);

    const reviewed = within(section).getByRole('heading', { name: /You still review/ }).closest('div')!.parentElement!;
    expect(reviewed.textContent).toMatch(/Every write is proposed first/);
    expect(reviewed.textContent).toMatch(/Transfers are verified case by case/);
  });

  it('no longer lists METRC sync as a roadmap-only item', () => {
    render(<LandingPage />);
    expect(screen.queryByText('METRC API sync')).toBeNull();
    const writeBack = screen.getByText('METRC write-back');
    expect(writeBack.parentElement?.textContent).toMatch(/Soon/);
  });
});
