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

describe('LandingPage hero', () => {
  it('leads with the connected-platform value proposition at full opacity', () => {
    render(<LandingPage />);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.textContent).toMatch(/The plan, the SOP,/);
    expect(h1.textContent).toMatch(/One system/);
    expect(h1.getAttribute('style')).toBeNull();
    expect(screen.getByText(/connects your plant map, your standard operating procedures, your crew/i)).toBeTruthy();
  });

  it('makes the free trial the primary CTA and keeps the demo as secondary', () => {
    render(<LandingPage />);
    const trialButtons = screen.getAllByRole('button', { name: /Start 14-day free trial — no card needed/ });
    expect(trialButtons.length).toBeGreaterThanOrEqual(2);
    const demoLinks = screen.getAllByRole('link', { name: /Book a demo/ });
    expect(demoLinks[0].getAttribute('href')).toContain('/demo');
    expect(screen.getByText(/14-day trial, no card/)).toBeTruthy();
    expect(screen.getByText(/Unlimited free floor users/)).toBeTruthy();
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

describe('LandingPage pillars', () => {
  it('has an anchored section for each of the four pillars plus the loop', () => {
    render(<LandingPage />);
    expect(screen.getByRole('heading', { name: /Five things that usually live in five places/ }).closest('section')?.id).toBe('platform');
    expect(screen.getByRole('heading', { name: /Every room\.\s*Every bench\.\s*Every plant\./ }).closest('section')?.id).toBe('cultivation');
    expect(screen.getByRole('heading', { name: /Write it once\.\s*Run it every cycle\./ }).closest('section')?.id).toBe('sops');
    expect(screen.getByRole('heading', { name: /it becomes a task/ }).closest('section')?.id).toBe('tasks');
    expect(screen.getByRole('heading', { name: /Ask the facility/ }).closest('section')?.id).toBe('ai');
  });

  it('does not claim that cultivation SOPs auto-generate tasks today', () => {
    render(<LandingPage />);
    expect(screen.queryByText(/auto-generates tasks/i)).toBeNull();
    expect(screen.queryByText(/generates all tasks automatically/i)).toBeNull();
    const roadmap = screen.getByText('SOP launches that schedule the week');
    expect(roadmap.parentElement?.textContent).toMatch(/Soon/);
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
    const heading = screen.getByRole('heading', { name: /Connected to METRC/ });
    const section = heading.closest('section')!;
    expect(section.id).toBe('metrc');
    expect(section.textContent).toMatch(/Track & Trace Tools \(T3\)/);
    expect(section.textContent).toMatch(/every 15 minutes/);

    const synced = within(section).getByRole('heading', { name: /Synced today/ }).closest('div')!.parentElement!;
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
