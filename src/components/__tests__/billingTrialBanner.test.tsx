/**
 * TrialBanner variants from `BillingStatus` fixtures, plus the onboarding
 * wizard's show/skip rules.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/billingTrialBanner.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { BillingStatus } from '../../../shared/billing/types';

const billing = vi.hoisted(() => ({ status: null as BillingStatus | null }));
vi.mock('../../contexts/BillingContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../contexts/BillingContext')>();
  return {
    ...actual,
    useBilling: () => ({
      status: billing.status, loading: false, error: null, refresh: async () => {},
      billingError: null, dismissBillingError: () => {}, checkoutOutcome: null, dismissCheckoutOutcome: () => {},
    }),
  };
});

import { TrialBanner, trialBannerModel } from '../TrialBanner';
import { OnboardingWizard, ONBOARDED_KEY } from '../OnboardingWizard';

const trialing: BillingStatus = {
  companyId: 'c1', billingMode: 'self_serve', paymentProvider: 'stripe', planCode: 'trial', subscriptionStatus: 'trialing',
  trialEndsAt: new Date(Date.now() + 11 * 86400_000).toISOString(), trialDaysLeft: 11,
  currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
  basePriceCents: 5000, metrcSeatPriceCents: 2000, paidMetrcSeats: 0, assignedMetrcSeats: 0,
  paymentMethod: null, billingEmail: null,
  credits: {
    availableMicrocredits: 380_000, reservedMicrocredits: 0, trialRemainingMicrocredits: 380_000,
    includedRemainingMicrocredits: 0, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000,
    lowCredit: false, nextResetAt: null,
  },
  autoReload: { enabled: false, thresholdMicrocredits: null, packCode: null, monthlyCapCents: null, spentThisPeriodCents: 0 },
  enforcement: { shadowMode: false, writesAllowed: true, aiAllowed: true, metrcMutationsAllowed: false },
  canManage: true, portalAvailable: false, checkoutAvailable: true,
};

beforeEach(() => {
  billing.status = trialing;
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(cleanup);

describe('trialBannerModel', () => {
  it('is silent for grandfathered / enterprise accounts and for healthy active ones', () => {
    expect(trialBannerModel(null)).toBeNull();
    expect(trialBannerModel({ ...trialing, billingMode: 'grandfathered' })).toBeNull();
    expect(trialBannerModel({ ...trialing, subscriptionStatus: 'active', planCode: 'workspace_monthly' })).toBeNull();
  });

  it('formats the trial line', () => {
    const m = trialBannerModel(trialing)!;
    expect(m.text).toBe('11 days left · 380/500 AI credits');
    expect(m.cta).toBe('Activate workspace');
    expect(m.tone).toBe('trial');
    expect(m.dismissible).toBe(true);
  });

  it('turns urgent and sticky in the last three days', () => {
    const m = trialBannerModel({ ...trialing, trialDaysLeft: 2 })!;
    expect(m.tone).toBe('warn');
    expect(m.dismissible).toBe(false);
    expect(m.text).toMatch(/^2 days left/);
  });

  it('flags read-only only when enforcement actually blocks writes', () => {
    const expiredShadow = trialBannerModel({ ...trialing, subscriptionStatus: 'trial_expired', enforcement: { shadowMode: true, writesAllowed: false, aiAllowed: false, metrcMutationsAllowed: false } })!;
    expect(expiredShadow.readOnly).toBe(false);
    const expired = trialBannerModel({ ...trialing, subscriptionStatus: 'trial_expired', enforcement: { shadowMode: false, writesAllowed: false, aiAllowed: false, metrcMutationsAllowed: false } })!;
    expect(expired.readOnly).toBe(true);
    expect(expired.tone).toBe('block');
    expect(expired.detail).toMatch(/read-only/);
  });

  it('asks for a card when past due or unpaid', () => {
    expect(trialBannerModel({ ...trialing, subscriptionStatus: 'past_due' })!.cta).toBe('Update payment method');
    expect(trialBannerModel({ ...trialing, subscriptionStatus: 'unpaid' })!.tone).toBe('block');
  });

  it('lets a workspace-level 402 override a stale status (streaming chat included)', () => {
    const expired = trialBannerModel(trialing, { error: 'Your trial ended on Dec 20.', code: 'TRIAL_EXPIRED', billing: { subscriptionStatus: 'trial_expired', trialEndsAt: '2026-12-20T00:00:00Z' }, upgradePath: '/settings?section=billing' })!;
    expect(expired.tone).toBe('block');
    expect(expired.readOnly).toBe(true);
    expect(expired.detail).toBe('Your trial ended on Dec 20.');
    expect(expired.cta).toBe('Activate workspace');

    const inactive = trialBannerModel({ ...trialing, subscriptionStatus: 'active' }, { error: 'Subscription is past due.', code: 'SUBSCRIPTION_INACTIVE', billing: { subscriptionStatus: 'past_due', trialEndsAt: null }, upgradePath: '/settings?section=billing' })!;
    expect(inactive.cta).toBe('Update payment method');

    const canceled = trialBannerModel({ ...trialing, subscriptionStatus: 'active' }, { error: 'Subscription canceled.', code: 'SUBSCRIPTION_INACTIVE', billing: { subscriptionStatus: 'canceled', trialEndsAt: null }, upgradePath: '/settings?section=billing' })!;
    expect(canceled.cta).toBe('Reactivate workspace');

    const pm = trialBannerModel({ ...trialing, subscriptionStatus: 'active' }, { error: 'Add a card first.', code: 'PAYMENT_METHOD_REQUIRED', upgradePath: '/settings?section=billing' })!;
    expect(pm.tone).toBe('warn');
    expect(pm.cta).toBe('Add payment method');
  });

  it('leaves credit and Metrc-seat refusals to their own UI', () => {
    const creditsOut = trialBannerModel(trialing, { error: 'Out of credits.', code: 'INSUFFICIENT_CREDITS', upgradePath: '/settings?section=billing' })!;
    expect(creditsOut.text).toBe('11 days left · 380/500 AI credits');
    expect(trialBannerModel({ ...trialing, subscriptionStatus: 'active' }, { error: 'Seat required.', code: 'METRC_SEAT_REQUIRED', upgradePath: '/settings?section=billing' })).toBeNull();
  });
});

describe('TrialBanner', () => {
  it('renders the trial bar and routes the CTA to billing', () => {
    const open = vi.fn();
    render(<TrialBanner onOpenBilling={open} />);
    expect(screen.getByTestId('trial-banner').textContent).toContain('11 days left · 380/500 AI credits');
    fireEvent.click(screen.getByRole('button', { name: 'Activate workspace' }));
    expect(open).toHaveBeenCalled();
  });

  it('can be hidden for the day while trialing', () => {
    render(<TrialBanner onOpenBilling={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hide for today' }));
    expect(screen.queryByTestId('trial-banner')).toBeNull();
    cleanup();
    render(<TrialBanner onOpenBilling={vi.fn()} />);
    expect(screen.queryByTestId('trial-banner')).toBeNull();
  });

  it('offers "Ask a director" to non-managers and cannot be dismissed once expired', () => {
    billing.status = { ...trialing, subscriptionStatus: 'trial_expired', canManage: false };
    render(<TrialBanner onOpenBilling={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Ask a director' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide for today' })).toBeNull();
  });

  it('renders nothing for non-self-serve accounts', () => {
    billing.status = { ...trialing, billingMode: 'internal' };
    render(<TrialBanner onOpenBilling={vi.fn()} />);
    expect(screen.queryByTestId('trial-banner')).toBeNull();
  });
});

describe('OnboardingWizard', () => {
  it('shows once for a trialing workspace and remembers being skipped', () => {
    const nav = vi.fn();
    render(<OnboardingWizard onNavigate={nav} userName="Dana Fields" />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText(/Welcome, Dana\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem(ONBOARDED_KEY)).toMatch(/^skipped:/);
    cleanup();
    render(<OnboardingWizard onNavigate={nav} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('hands off to Settings → Team from the invite step and marks itself done', () => {
    const nav = vi.fn();
    render(<OnboardingWizard onNavigate={nav} />);
    fireEvent.click(screen.getByRole('button', { name: /Invite the crew/ }));
    expect(screen.getByText(/Always free — \$0\/seat/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Invite team/ }));
    expect(nav).toHaveBeenCalledWith('settings', 'team');
    expect(localStorage.getItem(ONBOARDED_KEY)).toMatch(/^done:/);
  });

  it('stays hidden when the workspace is not trialing', () => {
    billing.status = { ...trialing, subscriptionStatus: 'active' };
    render(<OnboardingWizard onNavigate={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
