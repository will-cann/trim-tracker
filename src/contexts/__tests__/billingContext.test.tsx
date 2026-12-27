/**
 * BillingContext: loads billing-status when signed in, surfaces a 402 body
 * broadcast by fetchWithAuth as `billingError`, and consumes `?billing=…`.
 *
 * Run with:
 *     npx vitest run src/contexts/__tests__/billingContext.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import type { BillingErrorBody, BillingStatus } from '../../../shared/billing/types';

const auth = vi.hoisted(() => ({ user: { id: 'u1', email: 'd@x.com', role: 'director' } as null | { id: string; email: string; role: string } }));
vi.mock('../authContext', () => ({
  AUTH_RETURN_EVENT: 'neurocann:auth-return',
  useAuth: () => ({ user: auth.user, loading: false, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), getToken: async () => 'tok' }),
}));

const api = vi.hoisted(() => ({ getBillingStatus: vi.fn<() => Promise<BillingStatus | null>>() }));
vi.mock('../../services/billingApi', () => ({ getBillingStatus: api.getBillingStatus }));

import { BillingProvider, checkoutOutcomeFromSearch, useBilling } from '../BillingContext';
import { AUTH_RETURN_EVENT } from '../authContext';
import { fetchWithAuth, BILLING_ERROR_EVENT } from '../../services/apiService';

export const trialingStatus: BillingStatus = {
  companyId: 'c1', billingMode: 'self_serve', paymentProvider: 'stripe', planCode: 'trial', subscriptionStatus: 'trialing',
  trialEndsAt: new Date(Date.now() + 11 * 86400_000).toISOString(), trialDaysLeft: 11,
  currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
  basePriceCents: 5000, metrcSeatPriceCents: 2000, paidMetrcSeats: 0, assignedMetrcSeats: 0,
  paymentMethod: null, billingEmail: 'd@x.com',
  credits: {
    availableMicrocredits: 380_000, reservedMicrocredits: 0, trialRemainingMicrocredits: 380_000,
    includedRemainingMicrocredits: 0, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000,
    lowCredit: false, nextResetAt: null,
  },
  autoReload: { enabled: false, thresholdMicrocredits: null, packCode: null, monthlyCapCents: null, spentThisPeriodCents: 0 },
  enforcement: { shadowMode: true, writesAllowed: true, aiAllowed: true, metrcMutationsAllowed: false },
  canManage: true, portalAvailable: false, checkoutAvailable: true,
};

const insufficient: BillingErrorBody = {
  error: 'Out of AI credits.',
  code: 'INSUFFICIENT_CREDITS',
  billing: { subscriptionStatus: 'trialing', trialEndsAt: trialingStatus.trialEndsAt, availableMicrocredits: 0, requiredMicrocredits: 60_000, workflow: 'ai_chat' },
  upgradePath: '/settings?section=billing',
};

const Probe: React.FC = () => {
  const b = useBilling();
  return (
    <div>
      <span data-testid="status">{b.status ? b.status.subscriptionStatus : 'none'}</span>
      <span data-testid="loading">{String(b.loading)}</span>
      <span data-testid="error-code">{b.billingError?.code ?? ''}</span>
      <span data-testid="outcome">{b.checkoutOutcome ?? ''}</span>
      <button onClick={b.dismissBillingError}>dismiss</button>
      <button onClick={() => void b.refresh()}>refresh</button>
    </div>
  );
};

beforeEach(() => {
  auth.user = { id: 'u1', email: 'd@x.com', role: 'director' };
  api.getBillingStatus.mockReset();
  api.getBillingStatus.mockResolvedValue(trialingStatus);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('BillingProvider', () => {
  it('loads billing status once signed in', async () => {
    render(<BillingProvider><Probe /></BillingProvider>);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('trialing'));
    expect(api.getBillingStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('loading').textContent).toBe('false');
  });

  it('stays inert when signed out', async () => {
    auth.user = null;
    render(<BillingProvider><Probe /></BillingProvider>);
    await act(async () => {});
    expect(api.getBillingStatus).not.toHaveBeenCalled();
    expect(screen.getByTestId('status').textContent).toBe('none');
  });

  it('populates billingError from the 402 window event and refreshes the snapshot', async () => {
    render(<BillingProvider><Probe /></BillingProvider>);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('trialing'));
    api.getBillingStatus.mockResolvedValue({ ...trialingStatus, credits: { ...trialingStatus.credits, availableMicrocredits: 0, lowCredit: true } });

    act(() => {
      window.dispatchEvent(new CustomEvent(BILLING_ERROR_EVENT, { detail: insufficient }));
    });
    expect(screen.getByTestId('error-code').textContent).toBe('INSUFFICIENT_CREDITS');
    await waitFor(() => expect(api.getBillingStatus).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByText('dismiss'));
    expect(screen.getByTestId('error-code').textContent).toBe('');
  });

  it('ignores events whose detail is not a billing body', async () => {
    render(<BillingProvider><Probe /></BillingProvider>);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('trialing'));
    act(() => { window.dispatchEvent(new CustomEvent(BILLING_ERROR_EVENT, { detail: { nope: true } })); });
    expect(screen.getByTestId('error-code').textContent).toBe('');
  });

  it('end to end: a 402 from fetchWithAuth reaches the context and the caller still gets the response', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(insufficient), { status: 402, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchFn);
    render(<BillingProvider><Probe /></BillingProvider>);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('trialing'));

    let response: Response | null = null;
    await act(async () => { response = await fetchWithAuth('/.netlify/functions/ai-parse', { method: 'POST' }); });
    expect(response!.status).toBe(402);
    expect(await response!.json()).toEqual(insufficient); // body still readable by the caller
    await waitFor(() => expect(screen.getByTestId('error-code').textContent).toBe('INSUFFICIENT_CREDITS'));
  });

  it('does not broadcast a 402 whose body is not a billing error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Payment Required', { status: 402 })));
    render(<BillingProvider><Probe /></BillingProvider>);
    await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('trialing'));
    await act(async () => { await fetchWithAuth('/x'); });
    expect(screen.getByTestId('error-code').textContent).toBe('');
  });

  it('consumes ?billing=success, strips it from the URL and re-polls', async () => {
    vi.useFakeTimers();
    try {
      window.history.replaceState(null, '', '/settings?section=billing&billing=success');
      render(<BillingProvider><Probe /></BillingProvider>);
      expect(screen.getByTestId('outcome').textContent).toBe('success');
      expect(window.location.search).toBe('?section=billing');
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      // initial load + 4 scheduled polls
      expect(api.getBillingStatus).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it('picks up ?billing= when the Auth0 callback restores the deep link after the provider mounted', async () => {
    // Stripe → /settings?section=billing&billing=success → Auth0 login → callback restores the URL and fires the event.
    render(<BillingProvider><Probe /></BillingProvider>);
    expect(screen.getByTestId('outcome').textContent).toBe('');
    window.history.replaceState(null, '', '/settings?section=billing&billing=cancel');
    act(() => { window.dispatchEvent(new CustomEvent(AUTH_RETURN_EVENT, { detail: { path: '/settings?section=billing&billing=cancel' } })); });
    expect(screen.getByTestId('outcome').textContent).toBe('cancel');
    expect(window.location.search).toBe('?section=billing');
  });

  it('checkoutOutcomeFromSearch only recognises success and cancel', () => {
    expect(checkoutOutcomeFromSearch('?billing=success')).toBe('success');
    expect(checkoutOutcomeFromSearch('?section=billing&billing=cancel')).toBe('cancel');
    expect(checkoutOutcomeFromSearch('?billing=nope')).toBeNull();
    expect(checkoutOutcomeFromSearch('')).toBeNull();
  });

  it('surfaces load errors without throwing', async () => {
    api.getBillingStatus.mockRejectedValue(new Error('boom'));
    const Err: React.FC = () => <span data-testid="err">{useBilling().error ?? ''}</span>;
    render(<BillingProvider><Err /></BillingProvider>);
    await waitFor(() => expect(screen.getByTestId('err').textContent).toBe('boom'));
  });
});

describe('useBilling outside a provider', () => {
  it('returns an inert value', () => {
    render(<Probe />);
    expect(screen.getByTestId('status').textContent).toBe('none');
    expect(screen.getByTestId('loading').textContent).toBe('false');
  });
});
