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
vi.mock('../../services/billingApi', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../services/billingApi')>()), getBillingStatus: api.getBillingStatus }));

import { BillingProvider, checkoutOutcomeFromSearch, useBilling, FOCUS_REFRESH_MIN_MS, PROVISIONING_RETRY_MS } from '../BillingContext';
import { AUTH_RETURN_EVENT } from '../authContext';
import { fetchWithAuth, AI_USAGE_EVENT, BILLING_ERROR_EVENT, aiParse } from '../../services/apiService';
import { BillingProvisioningError } from '../../services/billingApi';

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

  describe('fresh sign-up whose billing row is still being provisioned', () => {
    const provisioning = () => new BillingProvisioningError('Billing for this workspace is still being set up.', 2000);
    const Err: React.FC = () => <span data-testid="err">{useBilling().error ?? ''}</span>;

    it('stays loading (no error, no enterprise status) and retries until the trial row lands', async () => {
      vi.useFakeTimers();
      try {
        api.getBillingStatus.mockRejectedValueOnce(provisioning()).mockResolvedValue(trialingStatus);
        render(<BillingProvider><Probe /><Err /></BillingProvider>);
        await act(async () => {});
        expect(api.getBillingStatus).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('status').textContent).toBe('none');
        expect(screen.getByTestId('loading').textContent).toBe('true');
        expect(screen.getByTestId('err').textContent).toBe('');

        await act(async () => { await vi.advanceTimersByTimeAsync(PROVISIONING_RETRY_MS[0]); });
        expect(api.getBillingStatus).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('status').textContent).toBe('trialing');
        expect(screen.getByTestId('loading').textContent).toBe('false');
      } finally {
        vi.useRealTimers();
      }
    });

    it('billingApi.getBillingStatus turns the 503 provisioning body into BillingProvisioningError; other 503s stay plain errors', async () => {
      const { getBillingStatus: real } = await vi.importActual<typeof import('../../services/billingApi')>('../../services/billingApi');
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Still setting up.', provisioning: true, retryAfterMs: 2500 }), { status: 503, headers: { 'Content-Type': 'application/json' } })));
      const err = await real().catch((e: unknown) => e) as BillingProvisioningError;
      expect(err.name).toBe('BillingProvisioningError');
      expect(err.message).toBe('Still setting up.');
      expect(err.retryAfterMs).toBe(2500);

      vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
      const plain = await real().catch((e: unknown) => e) as Error;
      expect(plain.name).toBe('BillingApiError');
      expect(plain.message).toBe('Could not load billing status.');
    });

    it('gives up after the bounded retries and shows the server message', async () => {
      vi.useFakeTimers();
      try {
        api.getBillingStatus.mockRejectedValue(provisioning());
        render(<BillingProvider><Probe /><Err /></BillingProvider>);
        await act(async () => {});
        for (const ms of PROVISIONING_RETRY_MS) await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
        expect(api.getBillingStatus).toHaveBeenCalledTimes(1 + PROVISIONING_RETRY_MS.length);
        expect(screen.getByTestId('err').textContent).toBe('Billing for this workspace is still being set up.');
        expect(screen.getByTestId('loading').textContent).toBe('false');
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(api.getBillingStatus).toHaveBeenCalledTimes(1 + PROVISIONING_RETRY_MS.length); // no polling
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('keeping the balance fresh without polling', () => {
    it('re-reads the status when a metered AI call reports usage', async () => {
      render(<BillingProvider><Probe /></BillingProvider>);
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('trialing'));
      api.getBillingStatus.mockResolvedValue({ ...trialingStatus, subscriptionStatus: 'active' });
      act(() => { window.dispatchEvent(new CustomEvent(AI_USAGE_EVENT, { detail: { workflow: 'ai_chat' } })); });
      await waitFor(() => expect(screen.getByTestId('status').textContent).toBe('active'));
      expect(api.getBillingStatus).toHaveBeenCalledTimes(2);
    });

    it('end to end: apiService.aiParse fires the usage event after the reply, for JSON and streamed replies', async () => {
      const usage: unknown[] = [];
      const onUsage = (e: Event) => usage.push((e as CustomEvent).detail);
      window.addEventListener(AI_USAGE_EVENT, onUsage);
      try {
        const request: Parameters<typeof aiParse>[0] = { message: 'hello', context: { hasActiveSession: false, trimmerProfiles: [], existingEntries: [] } };
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ actions: [], message: 'hi' }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
        await aiParse(request);
        expect(usage).toEqual([{ workflow: 'ai_chat' }]);

        const ndjson = [JSON.stringify({ type: 'text_delta', text: 'h' }), JSON.stringify({ type: 'done', actions: [], message: 'hi' })].join('\n') + '\n';
        vi.stubGlobal('fetch', vi.fn(async () => new Response(ndjson, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })));
        await aiParse({ ...request, onTextDelta: () => {} });
        expect(usage).toHaveLength(2);

        // A refusal never ran the model, so nothing was charged and nothing fires.
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(insufficient), { status: 402, headers: { 'Content-Type': 'application/json' } })));
        await expect(aiParse(request)).rejects.toThrow();
        expect(usage).toHaveLength(2);
      } finally {
        window.removeEventListener(AI_USAGE_EVENT, onUsage);
      }
    });

    it('fetchWithAuth reports usage for the other metered functions but not for ordinary reads', async () => {
      const usage: unknown[] = [];
      const onUsage = (e: Event) => usage.push((e as CustomEvent).detail);
      window.addEventListener(AI_USAGE_EVENT, onUsage);
      try {
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })));
        await fetchWithAuth('/.netlify/functions/generate-report', { method: 'POST' });
        await fetchWithAuth('/.netlify/functions/get-harvests?status=active');
        await fetchWithAuth('/.netlify/functions/billing-status');
        expect(usage).toEqual([{ workflow: 'generate-report' }]);
      } finally {
        window.removeEventListener(AI_USAGE_EVENT, onUsage);
      }
    });

    it('re-reads on focus at most once per FOCUS_REFRESH_MIN_MS', async () => {
      vi.useFakeTimers();
      try {
        render(<BillingProvider><Probe /></BillingProvider>);
        await act(async () => {});
        expect(api.getBillingStatus).toHaveBeenCalledTimes(1);

        act(() => { window.dispatchEvent(new Event('focus')); });
        await act(async () => {});
        expect(api.getBillingStatus).toHaveBeenCalledTimes(1); // just loaded; throttled

        await act(async () => { await vi.advanceTimersByTimeAsync(FOCUS_REFRESH_MIN_MS); });
        act(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
        await act(async () => {});
        expect(api.getBillingStatus).toHaveBeenCalledTimes(2); // one refresh for the pair of events

        await act(async () => { await vi.advanceTimersByTimeAsync(5 * 60_000); });
        expect(api.getBillingStatus).toHaveBeenCalledTimes(2); // idle tab: nothing scheduled
      } finally {
        vi.useRealTimers();
      }
    });

    it('does nothing for AI usage or focus when signed out', async () => {
      auth.user = null;
      render(<BillingProvider><Probe /></BillingProvider>);
      await act(async () => {});
      act(() => {
        window.dispatchEvent(new CustomEvent(AI_USAGE_EVENT, { detail: { workflow: 'ai_chat' } }));
        window.dispatchEvent(new Event('focus'));
      });
      await act(async () => {});
      expect(api.getBillingStatus).not.toHaveBeenCalled();
    });
  });
});

describe('useBilling outside a provider', () => {
  it('returns an inert value', () => {
    render(<Probe />);
    expect(screen.getByTestId('status').textContent).toBe('none');
    expect(screen.getByTestId('loading').textContent).toBe('false');
  });
});
