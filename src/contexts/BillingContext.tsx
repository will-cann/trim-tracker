import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AUTH_RETURN_EVENT, useAuth } from './authContext';
import { BILLING_ERROR_EVENT } from '../services/apiService';
import { getBillingStatus } from '../services/billingApi';
import type { BillingErrorBody, BillingStatus } from '../../shared/billing/types';

/**
 * Company billing state for the signed-in app: the `billing-status` snapshot
 * (plan, trial, credits, enforcement) plus the most recent 402 any API call
 * returned (`fetchWithAuth` broadcasts it as `neurocann:billing-error`).
 *
 * Billing is optional: a deploy without the billing functions, or a company
 * with no `billing_accounts` row, yields `status === null` and every consumer
 * renders nothing billing-related.
 */

export type CheckoutOutcome = 'success' | 'cancel';

export interface BillingContextValue {
    status: BillingStatus | null;
    loading: boolean;
    error: string | null;
    refresh: () => Promise<void>;
    billingError: BillingErrorBody | null;
    dismissBillingError: () => void;
    /** `?billing=success|cancel` seen on load (Stripe Checkout return), cleared with `dismissCheckoutOutcome`. */
    checkoutOutcome: CheckoutOutcome | null;
    dismissCheckoutOutcome: () => void;
}

const BillingContext = createContext<BillingContextValue | undefined>(undefined);

/** The `billing` query value when it is a checkout outcome. */
export function checkoutOutcomeFromSearch(search: string): CheckoutOutcome | null {
    const value = new URLSearchParams(search).get('billing');
    return value === 'success' || value === 'cancel' ? value : null;
}

/**
 * Reads and strips `?billing=…` from the current URL. Runs at mount and again
 * after the Auth0 callback: a Stripe return that had to sign in again lands on
 * `/?code=…&state=…` first and only gets its deep link (with `billing=…`)
 * back when `authContext` restores it.
 */
function consumeCheckoutParam(): CheckoutOutcome | null {
    if (typeof window === 'undefined') return null;
    const url = new URL(window.location.href);
    const value = checkoutOutcomeFromSearch(url.search);
    if (!value) return null;
    url.searchParams.delete('billing');
    url.searchParams.delete('mock_checkout');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    return value;
}

function isBillingErrorBody(value: unknown): value is BillingErrorBody {
    return Boolean(value) && typeof value === 'object' && typeof (value as BillingErrorBody).code === 'string';
}

/** Webhooks lag a returning checkout by a few seconds; poll until the status moves or we give up. */
const SUCCESS_POLL_MS = [1500, 3000, 5000, 8000];

export const BillingProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    const signedIn = Boolean(user);
    const [status, setStatus] = useState<BillingStatus | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [billingError, setBillingError] = useState<BillingErrorBody | null>(null);
    const [checkoutOutcome, setCheckoutOutcome] = useState<CheckoutOutcome | null>(() => consumeCheckoutParam());
    const loadSeq = useRef(0);

    const refresh = useCallback(async () => {
        const seq = ++loadSeq.current;
        setLoading(true);
        try {
            const next = await getBillingStatus();
            if (seq !== loadSeq.current) return;
            setStatus(next);
            setError(null);
        } catch (err) {
            if (seq !== loadSeq.current) return;
            setError(err instanceof Error ? err.message : 'Could not load billing status.');
        } finally {
            if (seq === loadSeq.current) setLoading(false);
        }
    }, []);

    // Load once signed in; forget everything on sign-out.
    useEffect(() => {
        if (!signedIn) {
            loadSeq.current++;
            setStatus(null);
            setBillingError(null);
            setLoading(false);
            return;
        }
        void refresh();
    }, [signedIn, refresh]);

    // The Auth0 callback restored a deep link that may carry the checkout outcome.
    useEffect(() => {
        const onAuthReturn = () => {
            const value = consumeCheckoutParam();
            if (value) setCheckoutOutcome(value);
        };
        window.addEventListener(AUTH_RETURN_EVENT, onAuthReturn);
        return () => window.removeEventListener(AUTH_RETURN_EVENT, onAuthReturn);
    }, []);

    // Returning from a successful checkout: re-poll while the webhook catches up.
    useEffect(() => {
        if (!signedIn || checkoutOutcome !== 'success') return;
        const timers = SUCCESS_POLL_MS.map((ms) => setTimeout(() => { void refresh(); }, ms));
        return () => timers.forEach(clearTimeout);
    }, [signedIn, checkoutOutcome, refresh]);

    // 402 from any API call.
    useEffect(() => {
        const onBillingError = (event: Event) => {
            const detail = (event as CustomEvent).detail;
            if (!isBillingErrorBody(detail)) return;
            setBillingError(detail);
            // The balance or subscription just changed under us; re-sync the snapshot.
            if (signedIn) void refresh();
        };
        window.addEventListener(BILLING_ERROR_EVENT, onBillingError);
        return () => window.removeEventListener(BILLING_ERROR_EVENT, onBillingError);
    }, [signedIn, refresh]);

    const dismissBillingError = useCallback(() => setBillingError(null), []);
    const dismissCheckoutOutcome = useCallback(() => setCheckoutOutcome(null), []);

    const value = useMemo<BillingContextValue>(() => ({
        status, loading, error, refresh, billingError, dismissBillingError, checkoutOutcome, dismissCheckoutOutcome,
    }), [status, loading, error, refresh, billingError, dismissBillingError, checkoutOutcome, dismissCheckoutOutcome]);

    return <BillingContext.Provider value={value}>{children}</BillingContext.Provider>;
};

const NO_BILLING: BillingContextValue = {
    status: null,
    loading: false,
    error: null,
    refresh: async () => {},
    billingError: null,
    dismissBillingError: () => {},
    checkoutOutcome: null,
    dismissCheckoutOutcome: () => {},
};

/**
 * Safe anywhere: components rendered outside a `BillingProvider` (tests, the
 * public site, the manifest picker) get an inert "no billing" value.
 */
export const useBilling = (): BillingContextValue => useContext(BillingContext) ?? NO_BILLING;

/* ─── Derived helpers shared by the banner, wizard and settings ─── */

export const isTrialing = (s: BillingStatus | null): boolean => s?.subscriptionStatus === 'trialing';

/** Self-serve accounts that are expected to pay; grandfathered / enterprise / internal never see billing nags. */
export const isSelfServe = (s: BillingStatus | null): boolean => s?.billingMode === 'self_serve';

export const writesBlocked = (s: BillingStatus | null): boolean =>
    Boolean(s && isSelfServe(s) && !s.enforcement.shadowMode && !s.enforcement.writesAllowed);
