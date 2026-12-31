/**
 * /pricing: the calculator math and the "Start free trial" CTA
 * (sessionStorage intent + Auth0 sign-up screen).
 *
 * Run with:
 *     npx vitest run src/components/__tests__/billingPricing.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const auth = vi.hoisted(() => ({ user: null as null | { id: string; email: string }, signup: vi.fn(), login: vi.fn() }));
vi.mock('../../contexts/authContext', () => ({
  useAuth: () => ({ user: auth.user, loading: false, login: auth.login, signup: auth.signup, logout: vi.fn(), getToken: async () => null }),
}));

import { PricingPage, computePricing, clampSeats, formatUsd, packCreditsPerDollar, MAX_METRC_SEATS } from '../public/PricingPage';
import { TRIAL_INTENT_KEY, readTrialIntent } from '../../services/billingApi';
import { CREDIT_PACKS, METRC_SEAT, PLANS } from '../../../shared/billing/plans';

beforeEach(() => {
  auth.user = null;
  auth.signup.mockReset();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('computePricing', () => {
  it('prices the monthly workspace plus seats', () => {
    const q = computePricing({ planCode: 'workspace_monthly', metrcSeats: 2 });
    expect(q.baseMonthlyCents).toBe(5000);
    expect(q.seatMonthlyCents).toBe(2 * METRC_SEAT.priceCents);
    expect(q.totalMonthlyCents).toBe(9000);
    expect(q.totalPerIntervalCents).toBe(9000);
    expect(q.includedCreditsPerMonth).toBe(1000);
  });

  it('normalises the annual workspace to a month and bills seats monthly on top', () => {
    const q = computePricing({ planCode: 'workspace_annual', metrcSeats: 3 });
    expect(q.basePerIntervalCents).toBe(PLANS.workspace_annual.priceCents);
    expect(q.baseMonthlyCents).toBe(Math.round(50000 / 12));
    expect(q.totalMonthlyCents).toBe(Math.round(50000 / 12) + 6000);
    expect(q.totalPerIntervalCents).toBe(50000 + 6000 * 12);
    expect(q.annualSavingsCents).toBe(5000 * 12 - 50000);
  });

  it('clamps seats to 0..maxQuantity and ignores junk', () => {
    expect(clampSeats(-3)).toBe(0);
    expect(clampSeats(2.9)).toBe(2);
    expect(clampSeats(Number.NaN)).toBe(0);
    expect(clampSeats(999)).toBe(MAX_METRC_SEATS);
    expect(computePricing({ planCode: 'workspace_monthly', metrcSeats: -1 }).seatMonthlyCents).toBe(0);
  });

  it('formats dollars and pack value', () => {
    expect(formatUsd(5000)).toBe('$50');
    expect(formatUsd(4167)).toBe('$41.67');
    expect(packCreditsPerDollar('pack_25')).toBe(100);
    expect(packCreditsPerDollar('pack_100')).toBe(105);
    expect(packCreditsPerDollar('pack_250')).toBe(110);
    expect(CREDIT_PACKS.pack_100.microcredits).toBe(10_500_000);
  });
});

describe('PricingPage', () => {
  it('renders the calculator and updates the total as seats change', () => {
    render(<PricingPage />);
    expect(document.title).toBe('Pricing — NeuroCann');
    expect(screen.getByText('Floor / task users: Free')).toBeTruthy();
    // Defaults to one seat: $50 + $20.
    expect(screen.getByTestId('total-monthly').textContent).toContain('$70');

    fireEvent.click(screen.getByRole('button', { name: 'More Metrc writer seats' }));
    expect(screen.getByTestId('total-monthly').textContent).toContain('$90');
    expect(screen.getByTestId('seat-subtotal').textContent).toContain('$40');

    fireEvent.change(screen.getByLabelText('Metrc writer seats'), { target: { value: '0' } });
    expect(screen.getByTestId('total-monthly').textContent).toContain('$50');
    expect(screen.getByRole('button', { name: 'Fewer Metrc writer seats' }).hasAttribute('disabled')).toBe(true);
  });

  it('explains included credits in plain units, the floor tier and the writer seat', () => {
    render(<PricingPage />);
    const allowance = screen.getByTestId('credit-allowance').textContent!;
    expect(allowance).toMatch(/1,000 credits a month/);
    expect(allowance).toMatch(/roughly \d[\d,]* quick questions, \d[\d,]* turns that change records or \d+ hours? of voice/);
    expect(screen.getByText(/Floor users are free, and completing a task, logging a weight or reading the map never touches a credit/)).toBeTruthy();
    expect(screen.getByText(/Packs are optional/)).toBeTruthy();
    expect(screen.getByText(/Reads are included; writes need their own Metrc login, so Metrc's audit trail says who/)).toBeTruthy();
    for (const q of ['Do we pay for every employee?', 'Will I be charged when the trial ends?', 'Why not just use ChatGPT?']) {
      expect(screen.getByRole('heading', { name: q })).toBeTruthy();
    }
  });

  it('switches to annual billing', () => {
    render(<PricingPage />);
    fireEvent.click(screen.getByRole('radio', { name: /Annual/ }));
    // $500/yr ÷ 12 + one $20 seat.
    expect(screen.getByTestId('total-monthly').textContent).toContain('$61.67');
    expect(screen.getByText(/billed \$500\/yr/)).toBeTruthy();
  });

  it('saves the trial intent and opens Auth0 sign-up', () => {
    render(<PricingPage />);
    fireEvent.click(screen.getByRole('button', { name: 'More Metrc writer seats' }));
    fireEvent.click(screen.getAllByRole('button', { name: /Start 14-day free trial — no card needed/ })[0]);

    expect(auth.signup).toHaveBeenCalledTimes(1);
    const raw = sessionStorage.getItem(TRIAL_INTENT_KEY);
    expect(raw).toBeTruthy();
    expect(JSON.parse(raw!)).toMatchObject({ planCode: 'workspace_monthly', metrcSeats: 2 });
    expect(readTrialIntent()).toMatchObject({ planCode: 'workspace_monthly', metrcSeats: 2 });
  });

  it('sends a signed-in visitor into the app instead of sign-up', () => {
    auth.user = { id: 'u1', email: 'x@y.com' };
    render(<PricingPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /Open your workspace/ })[0]);
    expect(auth.signup).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
  });
});
