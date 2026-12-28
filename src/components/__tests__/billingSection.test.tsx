/**
 * Settings → Billing rendered from `BillingStatus` fixtures (trialing, active,
 * past_due, grandfathered) through the real BillingProvider with billingApi
 * mocked. Activate → startCheckout; Manage billing → openPortal.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/billingSection.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { BillingInvoiceDto, BillingStatus, CreditBalance, CreditUsageBreakdown } from '../../../shared/billing/types';

const auth = vi.hoisted(() => ({ user: { id: 'u1', email: 'd@x.com', role: 'director', name: 'Dana' } }));
vi.mock('../../contexts/authContext', () => ({
  AUTH_RETURN_EVENT: 'neurocann:auth-return',
  useAuth: () => ({ user: auth.user, loading: false, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), getToken: async () => 'tok' }),
}));

const api = vi.hoisted(() => ({
  getBillingStatus: vi.fn<() => Promise<BillingStatus | null>>(),
  startCheckout: vi.fn<(req: unknown) => Promise<{ checkoutUrl: string }>>(),
  openPortal: vi.fn<() => Promise<{ portalUrl: string }>>(),
  listInvoices: vi.fn<() => Promise<BillingInvoiceDto[]>>(),
  getCreditUsage: vi.fn<(from: string, to: string) => Promise<CreditUsageBreakdown & { balance: CreditBalance }>>(),
  updateAutoReload: vi.fn(),
  readTrialIntent: vi.fn<() => TrialIntent | null>(() => null),
  clearTrialIntent: vi.fn(),
}));
vi.mock('../../services/billingApi', () => api);

import { BillingProvider } from '../../contexts/BillingContext';
import { BillingSection } from '../settings/BillingSection';
import type { TrialIntent } from '../../services/billingApi';

const credits: CreditBalance = {
  availableMicrocredits: 380_000, reservedMicrocredits: 0, trialRemainingMicrocredits: 380_000,
  includedRemainingMicrocredits: 0, purchasedRemainingMicrocredits: 0, includedMonthlyMicrocredits: 1_000_000,
  lowCredit: false, nextResetAt: null,
};

const base: BillingStatus = {
  companyId: 'c1', billingMode: 'self_serve', paymentProvider: 'stripe', planCode: 'trial', subscriptionStatus: 'trialing',
  trialEndsAt: new Date(Date.now() + 11 * 86400_000).toISOString(), trialDaysLeft: 11,
  currentPeriodStart: null, currentPeriodEnd: null, cancelAtPeriodEnd: false,
  basePriceCents: 5000, metrcSeatPriceCents: 2000, paidMetrcSeats: 0, assignedMetrcSeats: 0,
  paymentMethod: null, billingEmail: 'd@x.com', credits,
  autoReload: { enabled: false, thresholdMicrocredits: null, packCode: null, monthlyCapCents: null, spentThisPeriodCents: 0 },
  enforcement: { shadowMode: false, writesAllowed: true, aiAllowed: true, metrcMutationsAllowed: false },
  canManage: true, portalAvailable: false, checkoutAvailable: true,
};

const active: BillingStatus = {
  ...base, planCode: 'workspace_monthly', subscriptionStatus: 'active', trialEndsAt: null, trialDaysLeft: null,
  currentPeriodStart: '2026-12-01T00:00:00Z', currentPeriodEnd: '2027-01-01T00:00:00Z',
  paidMetrcSeats: 2, assignedMetrcSeats: 1,
  paymentMethod: { type: 'card', brand: 'Visa', last4: '4242', expMonth: 4, expYear: 2029 },
  credits: { ...credits, trialRemainingMicrocredits: 0, includedRemainingMicrocredits: 640_000, purchasedRemainingMicrocredits: 2_500_000, availableMicrocredits: 3_140_000, nextResetAt: '2027-01-01T00:00:00Z' },
  portalAvailable: true,
};

const usage: CreditUsageBreakdown & { balance: CreditBalance } = {
  periodStart: '2026-12-01T00:00:00Z', periodEnd: '2026-12-22T00:00:00Z', totalMicrocredits: 360_000,
  byWorkflow: [{ workflow: 'ai_chat', microcredits: 300_000, calls: 120 }, { workflow: 'invoice_parse', microcredits: 60_000, calls: 3 }],
  byUser: [{ userId: 'u1', userName: 'Dana', microcredits: 360_000, calls: 123 }],
  byDay: [], ledger: [], balance: credits,
};

const paidInvoice: BillingInvoiceDto = {
  id: 'inv1', kind: 'subscription', status: 'paid', invoiceNumber: 'NC-0001', subtotalCents: 9000, creditAppliedCents: 0, taxCents: 0, totalCents: 9000,
  lineItems: [], hostedInvoiceUrl: 'https://invoice.stripe.com/i/x', periodStart: '2026-12-01T00:00:00Z', periodEnd: '2027-01-01T00:00:00Z',
  paidAt: '2026-12-01T00:00:10Z', createdAt: '2026-12-01T00:00:00Z', failureReason: null,
};

function renderSection(status: BillingStatus) {
  api.getBillingStatus.mockResolvedValue(status);
  return render(<BillingProvider><BillingSection onOpenSection={vi.fn()} /></BillingProvider>);
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.readTrialIntent.mockReturnValue(null);
  api.getCreditUsage.mockResolvedValue(usage);
  api.listInvoices.mockResolvedValue([]);
  vi.stubGlobal('location', { ...window.location, assign: vi.fn(), href: 'http://localhost/', search: '', pathname: '/', hash: '' });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('trialing', () => {
  it('shows days left, trial credits and an Activate button that starts a subscription checkout', async () => {
    api.startCheckout.mockResolvedValue({ checkoutUrl: 'https://checkout.stripe.com/c/123' });
    renderSection(base);

    expect(await screen.findByText('14-day free trial')).toBeTruthy();
    expect(screen.getByText('11 days left')).toBeTruthy();
    expect(screen.getByTestId('credits-available').textContent).toBe('380');
    expect(await screen.findByText('Chat')).toBeTruthy(); // usage by workflow
    // "This period" is the trial itself (ends in 11 days → started 3 days ago), not a rolling 30-day window.
    const [from, to] = api.getCreditUsage.mock.calls[0];
    expect(to).toBe(base.trialEndsAt);
    expect(Math.round((Date.parse(to) - Date.parse(from)) / 86400_000)).toBe(14);

    fireEvent.change(screen.getByLabelText('Metrc writer seats'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Billing'), { target: { value: 'workspace_annual' } });
    fireEvent.click(screen.getByRole('button', { name: /Activate workspace/ }));

    await waitFor(() => expect(api.startCheckout).toHaveBeenCalledTimes(1));
    expect(api.startCheckout.mock.calls[0][0]).toMatchObject({ kind: 'subscription', planCode: 'workspace_annual', metrcSeats: 2 });
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/123'));
    expect(api.clearTrialIntent).toHaveBeenCalled();
  });

  it('pre-fills the checkout from the pricing-page intent', async () => {
    api.readTrialIntent.mockReturnValue({ planCode: 'workspace_annual', metrcSeats: 3, savedAt: '2026-12-22T00:00:00Z' });
    renderSection(base);
    expect(((await screen.findByLabelText('Metrc writer seats')) as HTMLInputElement).value).toBe('3');
    expect((screen.getByLabelText('Billing') as HTMLSelectElement).value).toBe('workspace_annual');
  });

  it('buys a credit pack through checkout', async () => {
    api.startCheckout.mockResolvedValue({ checkoutUrl: 'https://checkout.stripe.com/c/pack' });
    renderSection(base);
    await screen.findByText('14-day free trial');
    fireEvent.click(screen.getByRole('button', { name: /Buy 10,500 credits/ }));
    await waitFor(() => expect(api.startCheckout).toHaveBeenCalledWith(expect.objectContaining({ kind: 'credit_pack', packCode: 'pack_100' })));
  });

  it('shows checkout failures inline', async () => {
    api.startCheckout.mockRejectedValue(new Error('Stripe is not configured.'));
    renderSection(base);
    await screen.findByText('14-day free trial');
    fireEvent.click(screen.getByRole('button', { name: /Activate workspace/ }));
    expect(await screen.findByText('Stripe is not configured.')).toBeTruthy();
    expect(window.location.assign).not.toHaveBeenCalled();
  });

  it('hides director controls from non-managers', async () => {
    renderSection({ ...base, canManage: false });
    await screen.findByText('14-day free trial');
    expect(screen.queryByRole('button', { name: /Activate workspace/ })).toBeNull();
    expect(screen.getByText(/A director or admin can activate/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Buy 10,500 credits/ })).toBeNull();
    expect(api.listInvoices).not.toHaveBeenCalled();
  });
});

describe('active', () => {
  it('shows renewal, seats, card, the credit split, invoices, and opens the portal', async () => {
    api.openPortal.mockResolvedValue({ portalUrl: 'https://billing.stripe.com/p/1' });
    api.listInvoices.mockResolvedValue([paidInvoice]);
    renderSection(active);

    expect(await screen.findByText('NeuroCann Operations Workspace')).toBeTruthy();
    expect(screen.getByText(/renews/)).toBeTruthy();
    expect(screen.getByText(/2 Metrc writer seats/)).toBeTruthy();
    expect(screen.getByText(/4242/)).toBeTruthy();
    expect(screen.getByTestId('credits-available').textContent).toBe('3,140');
    expect(screen.getByText(/Included 640 \/ 1,000/)).toBeTruthy();
    expect(screen.getByText(/Purchased 2,500/)).toBeTruthy();
    expect(await screen.findByText('NC-0001')).toBeTruthy();
    expect(screen.getByRole('link', { name: /View/ }).getAttribute('href')).toBe('https://invoice.stripe.com/i/x');
    expect(api.getCreditUsage).toHaveBeenCalledWith('2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'); // the Stripe period
    expect(screen.queryByRole('button', { name: /Activate workspace/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Manage billing/ }));
    await waitFor(() => expect(window.location.assign).toHaveBeenCalledWith('https://billing.stripe.com/p/1'));
  });

  it('saves auto-reload and enforces the cap ≥ pack price rule', async () => {
    api.updateAutoReload.mockResolvedValue({ enabled: true, thresholdMicrocredits: 200_000, packCode: 'pack_25', monthlyCapCents: 10000, spentThisPeriodCents: 0 });
    renderSection(active);
    await screen.findByText('NeuroCann Operations Workspace');

    const toggle = screen.getByRole('checkbox');
    fireEvent.click(toggle);
    const save = screen.getByRole('button', { name: /Save auto-reload/ }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);

    fireEvent.change(screen.getByLabelText(/Monthly cap/), { target: { value: '10' } });
    expect(screen.getByText(/cap must cover at least one pack/)).toBeTruthy();
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/Monthly cap/), { target: { value: '100' } });
    fireEvent.click(save);
    await waitFor(() => expect(api.updateAutoReload).toHaveBeenCalledWith({ enabled: true, thresholdMicrocredits: 200_000, packCode: 'pack_25', monthlyCapCents: 10000 }));
  });
});

describe('past_due', () => {
  it('leads with updating the payment method', async () => {
    api.openPortal.mockResolvedValue({ portalUrl: 'https://billing.stripe.com/p/2' });
    renderSection({ ...active, subscriptionStatus: 'past_due', portalAvailable: true });
    expect(await screen.findByText('Past due')).toBeTruthy();
    expect(screen.getByText(/last payment failed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Update payment method/ }));
    await waitFor(() => expect(api.openPortal).toHaveBeenCalled());
  });
});

describe('grandfathered', () => {
  const grandfathered: BillingStatus = {
    ...active, billingMode: 'grandfathered', planCode: 'enterprise', paymentMethod: null, portalAvailable: false,
    currentPeriodStart: null, currentPeriodEnd: null, paidMetrcSeats: 0,
    credits: { ...credits, trialRemainingMicrocredits: 0, includedRemainingMicrocredits: 4_200_000, availableMicrocredits: 4_200_000, includedMonthlyMicrocredits: 5_000_000, nextResetAt: '2027-01-01T00:00:00Z' },
  };

  it('shows the plan and credits but no checkout, packs or invoices', async () => {
    renderSection(grandfathered);
    expect(await screen.findByText('Founding partner plan')).toBeTruthy();
    expect(screen.getByText(/Billed outside the app/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Activate/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Top up' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Invoices' })).toBeNull();
    expect(screen.getByTestId('credits-available').textContent).toBe('4,200');
  });

  it('has no "renews" line without a billing period, shows the enterprise allowance and the month reset, and is not LOW', async () => {
    renderSection(grandfathered);
    await screen.findByText('Founding partner plan');
    expect(screen.queryByText(/renews/)).toBeNull();
    expect(screen.queryByText(/ends /)).toBeNull();
    expect(screen.getByText(/Included 4,200 \/ 5,000/)).toBeTruthy();
    expect(screen.getByText(/Included credits reset/)).toBeTruthy();
    expect(screen.queryByText('low')).toBeNull();
  });

  it('still lists paid seats after the outside-billing note without a stray separator', async () => {
    renderSection({ ...grandfathered, paidMetrcSeats: 2 });
    await screen.findByText('Founding partner plan');
    const line = screen.getByText(/Billed outside the app/).textContent ?? '';
    expect(line).toMatch(/2 Metrc writer seats \(\$20\/mo each\) · Billed outside the app/);
  });
});

describe('shadow mode', () => {
  it('never shows a SHADOW badge; directors get a footnote, other roles nothing', async () => {
    const shadow: BillingStatus = { ...base, enforcement: { ...base.enforcement, shadowMode: true } };
    renderSection(shadow);
    await screen.findByText('14-day free trial');
    expect(screen.queryByText(/^shadow$/i)).toBeNull();
    expect(screen.getByTestId('billing-shadow-note').textContent).toMatch(/Billing preview/);
    cleanup();

    renderSection({ ...shadow, canManage: false });
    await screen.findByText('14-day free trial');
    expect(screen.queryByText(/shadow/i)).toBeNull();
    expect(screen.queryByTestId('billing-shadow-note')).toBeNull();
    cleanup();

    renderSection({ ...shadow, billingMode: 'grandfathered', planCode: 'enterprise', subscriptionStatus: 'active', trialEndsAt: null, trialDaysLeft: null });
    await screen.findByText('Founding partner plan');
    expect(screen.queryByTestId('billing-shadow-note')).toBeNull();
  });

  it('shows no footnote when enforcing', async () => {
    renderSection(base);
    await screen.findByText('14-day free trial');
    expect(screen.queryByTestId('billing-shadow-note')).toBeNull();
  });
});

describe('no billing', () => {
  it('explains when the deploy has no billing for this workspace', async () => {
    api.getBillingStatus.mockResolvedValue(null);
    render(<BillingProvider><BillingSection /></BillingProvider>);
    expect(await screen.findByText(/Billing isn't set up for this workspace/)).toBeTruthy();
  });
});
