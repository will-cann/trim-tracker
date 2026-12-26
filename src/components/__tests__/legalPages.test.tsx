/**
 * The public policy and contact pages (/terms, /privacy, /refunds, /contact):
 * they render without auth, name the legal entity, and carry the facts Stripe's
 * merchant review looks for.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/legalPages.test.tsx
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';

vi.mock('../../contexts/authContext', () => ({
  useAuth: () => ({ user: null, loading: false, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), getToken: async () => null }),
}));

import { PublicSite } from '../public/PublicSite';
import { matchPublicRoute } from '../../lib/publicRouter';
import { LEGAL_ENTITY_NAME, SUPPORT_EMAIL, formatLegalDate, formatMailingAddress } from '../../../shared/legal/company';

afterEach(() => {
  cleanup();
  document.title = '';
});

function renderPath(path: string) {
  const route = matchPublicRoute(path);
  if (!route) throw new Error(`${path} is not a public route`);
  return render(<PublicSite route={route} />);
}

describe('legal pages', () => {
  it.each([
    ['/terms', 'Terms of Service'],
    ['/privacy', 'Privacy Policy'],
    ['/refunds', 'Refund & Cancellation Policy'],
  ])('%s renders the policy with entity name and effective date', (path, title) => {
    renderPath(path);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
    expect(document.title).toBe(`${title} — NeuroCann`);
    expect(screen.getAllByText(new RegExp(LEGAL_ENTITY_NAME)).length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(`Effective ${formatLegalDate('2026-12-26')}`))).toBeTruthy();
    const toc = screen.getByRole('navigation', { name: 'On this page' });
    expect(within(toc).getAllByRole('link').length).toBeGreaterThan(3);
  });

  it('terms cover renewal, cancellation, credits, software-only and governing law', () => {
    renderPath('/terms');
    expect(screen.getByRole('heading', { name: /Subscriptions, trials and renewal/ })).toBeTruthy();
    expect(screen.getByText(/renew automatically/)).toBeTruthy();
    expect(screen.getByText(/Cancellation takes effect at the end of the current billing period/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: /we never touch the plant/ })).toBeTruthy();
    expect(screen.getByText(/laws of the State of New York/)).toBeTruthy();
    expect(screen.getByText(/non-refundable/)).toBeTruthy();
  });

  it('privacy names the processors and the deletion path', () => {
    renderPath('/privacy');
    for (const name of ['Anthropic', 'Deepgram', 'Stripe', 'SendGrid (Twilio)', 'Track & Trace Tools (T3)']) {
      expect(screen.getByRole('cell', { name })).toBeTruthy();
    }
    expect(screen.getByText(/We do not sell personal information/)).toBeTruthy();
    expect(screen.getByText(/Deletion on request\./)).toBeTruthy();
  });

  it('refunds spell out period-end cancellation and the credit-pack rule', () => {
    renderPath('/refunds');
    expect(screen.getByText(/end of the current billing period/)).toBeTruthy();
    expect(screen.getByText(/not refunded or prorated/)).toBeTruthy();
    expect(screen.getByText(/any credit from a pack has been used/)).toBeTruthy();
    expect(screen.getByText(/No card is required/)).toBeTruthy();
  });
});

describe('contact page', () => {
  it('shows the support email, address, response time and a demo link', () => {
    renderPath('/contact');
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.getByRole('link', { name: new RegExp(SUPPORT_EMAIL) }).getAttribute('href')).toBe(`mailto:${SUPPORT_EMAIL}`);
    const address = document.querySelector('address');
    expect(address?.textContent?.replace(/\s+/g, ' ')).toContain(LEGAL_ENTITY_NAME);
    for (const part of formatMailingAddress('|').split('|')) {
      expect(address?.textContent).toContain(part);
    }
    expect(screen.getByText(/Within one business day/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Book a 30-minute demo/ }).getAttribute('href')).toBe('/demo?from=contact');
  });
});

describe('public footer', () => {
  it('links to pricing, the three policies and contact', () => {
    renderPath('/contact');
    const footer = screen.getByRole('contentinfo');
    for (const href of ['/pricing', '/terms', '/privacy', '/refunds', '/contact']) {
      expect(footer.querySelector(`a[href="${href}"]`), href).toBeTruthy();
    }
  });
});
