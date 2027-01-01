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

/** Words the positioning sweep bans from any headline. "connected" only counts as an adjective for the product. */
const BANNED_IN_HEADLINES = /\b(platform|connected|seamless(ly)?|streamlines?d?|all-in-one|single source of truth|elevates?|supercharges?|seed[- ]to[- ]sale)\b/i;

const normalize = (s: string | null) => (s ?? '').replace(/\s+/g, ' ').trim();

describe('LandingPage hero', () => {
  it('keeps the approved headline and explains the product and audience up front', () => {
    render(<LandingPage />);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(normalize(h1.textContent)).toBe('Grow better. Grow revenue. Know why.');
    expect(h1.getAttribute('style')).toBeNull();
    const accent = h1.querySelector('.text-emerald-600');
    expect(normalize(accent?.textContent ?? '')).toBe('Know why.');
    const subhead = normalize(h1.nextElementSibling?.textContent ?? '');
    expect(subhead).toContain('software for licensed cannabis growers');
    expect(subhead).toMatch(/what happened in each room.+who’s assigned.+what’s still open/);
    expect(subhead).toMatch(/voice or chat.+draft a task for review.+Your team decides/);
    expect(subhead).not.toMatch(/fewer plants lost|underperforms.+get an answer/i);
  });

  it('makes the free trial the primary CTA and keeps the demo as secondary', () => {
    render(<LandingPage />);
    const trialButtons = screen.getAllByRole('button', { name: /Start 14-day free trial — no card needed/ });
    expect(trialButtons.length).toBeGreaterThanOrEqual(2);
    const demoLinks = screen.getAllByRole('link', { name: /Book a demo/ });
    expect(demoLinks[0].getAttribute('href')).toContain('/demo');
    expect(screen.getByText(/14-day trial, no card/)).toBeTruthy();
    expect(screen.getByText(/Unlimited free floor users/)).toBeTruthy();
    expect(screen.getByText('500 AI credits to start')).toBeTruthy();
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
  it('puts voice and chat first after the hero and separates a health lookup from a proposed task', () => {
    const { container } = render(<LandingPage />);
    const sections = Array.from(container.querySelectorAll('section'));
    expect(sections[0].querySelector('h1')).toBeTruthy();
    expect(sections[1].id).toBe('ai');
    const ai = sections[1];
    expect(within(ai).getByRole('heading', { name: 'Look up records and draft tasks' })).toBeTruthy();
    expect(ai.textContent).toMatch(/three reports on bench 3.+where it was reported, not what caused it/);
    const preview = within(ai).getByTestId('ai-proposed-action');
    expect(within(preview).getByText('Create Task')).toBeTruthy();
    expect(preview.textContent).toContain('Recheck bench 3 in Flower 2 for bud rot');
    expect(preview.textContent).not.toMatch(/Move Plants|Flower 3/);
    expect(within(preview).getByRole('button', { name: /Confirm/ })).toBeTruthy();
    expect(ai.textContent).toContain('Confirm adds the task to Dana’s list. It doesn’t change any plant records.');
    const controls = within(ai).getByTestId('ai-controls').textContent!;
    expect(controls).toMatch(/Look up records.+Review proposed changes/);
    expect(ai.textContent).toMatch(/Tap the mic to dictate/);
    expect(ai.textContent).not.toMatch(/ambient voice|why not just chatgpt|every action logged|train models/i);
  });

  it('has an anchored section for each pillar', () => {
    render(<LandingPage />);
    const pillars = {
      platform: 'From a room report to a crew task',
      cultivation: 'Room maps and plant health',
      sops: 'Cultivation SOPs',
      tasks: 'Shift assignments and follow-up',
      metrc: 'Metrc sync and transfers',
      'how-it-works': 'Set up your workspace',
      faq: 'Frequently asked questions',
    };
    for (const [id, name] of Object.entries(pillars)) {
      expect(screen.getByRole('heading', { name }).closest('section')?.id).toBe(id);
    }
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByRole('link', { name: 'Voice and chat' }).getAttribute('href')).toBe('/#ai');
  });

  it('keeps every headline out of the category vocabulary', () => {
    render(<LandingPage />);
    const headings = [...screen.getAllByRole('heading', { level: 1 }), ...screen.getAllByRole('heading', { level: 2 })];
    expect(headings.length).toBeGreaterThan(8);
    for (const h of headings) {
      expect(normalize(h.textContent), `headline "${normalize(h.textContent)}"`).not.toMatch(BANNED_IN_HEADLINES);
    }
  });

  it('explains how the lead and crew use the task list', () => {
    render(<LandingPage />);
    const sides = screen.getByTestId('tasks-two-sides').textContent!;
    expect(sides).toMatch(/Lead.*Check overdue work/);
    expect(sides).toMatch(/Crew.*mark work done/);
    const tasks = screen.getByRole('heading', { name: 'Shift assignments and follow-up' }).closest('section')!;
    const completedTask = within(tasks).getByText('Recheck bench 3 in Flower 2 for bud rot').parentElement!;
    expect(completedTask.textContent).toContain('Done');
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
    const roadmap = screen.getByText('Task scheduling from cultivation SOPs');
    expect(roadmap.parentElement?.textContent).toMatch(/Planned/);
  });

  it('answers homepage questions on billing, setup and what the app does today', () => {
    render(<LandingPage />);
    for (const q of ['Do we pay for every employee?', 'What does the crew see?', 'Will I be charged when the trial ends?', 'Can I use the room sheets we already have?', 'What happens to my records after the trial?', 'What can I ask in chat?', 'Do cultivation SOPs create tasks?', 'Do we still need Metrc?']) {
      expect(screen.getByRole('heading', { name: q })).toBeTruthy();
    }
    expect(screen.getByText(/^Not yet\. You can write and reuse the SOP calendar/)).toBeTruthy();
    expect(screen.getByText(/cancel the preview\. Ask again or enter the task yourself/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Why not just use ChatGPT?' })).toBeNull();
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
    const heading = screen.getByRole('heading', { name: 'Metrc sync and transfers' });
    const section = heading.closest('section')!;
    expect(section.id).toBe('metrc');
    expect(section.textContent).toMatch(/Track & Trace Tools \(T3\)/);
    expect(section.textContent).toMatch(/every 15 minutes/);

    const synced = within(section).getByRole('heading', { level: 3, name: 'Records from Metrc' }).closest('div')!.parentElement!;
    expect(synced.textContent).toMatch(/Packages/);
    expect(synced.textContent).toMatch(/Plants and plant batches/);
    expect(synced.textContent).toMatch(/Harvests/);

    const reviewed = within(section).getByRole('heading', { name: 'Transfer review and setup' }).closest('div')!.parentElement!;
    expect(reviewed.textContent).toMatch(/Case checks.+item, quantity, source lot and lab status/);
    expect(reviewed.textContent).toMatch(/if live transfers are enabled and you have permission/);
  });

  it('no longer lists METRC sync as a roadmap-only item', () => {
    render(<LandingPage />);
    expect(screen.queryByText('METRC API sync')).toBeNull();
    const writeBack = screen.getByText('Metrc harvest and package writes');
    expect(writeBack.parentElement?.textContent).toMatch(/Planned/);
  });
});
