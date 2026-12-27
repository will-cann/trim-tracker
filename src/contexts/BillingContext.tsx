import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AUTH_RETURN_EVENT, useAuth } from './authContext';
import { AI_USAGE_EVENT, BILLING_ERROR_EVENT } from '../services/apiService';
import { BillingProvisioningError, getBillingStatus } from '../services/billingApi';
import type { BillingErrorBody, BillingStatus } from '../../shared/billing/types';

/**
 * Company billing state for the signed-in app: the `billing-status` snapshot
 * (plan, trial, credits, enforcement) plus the most recent 402 any API call
 * returned (`fetchWithAuth` broadcasts it as `neurocann:billing-error`).
 *
 * The snapshot is re-read when it is likely to have moved: after every
 * metered AI call (`neurocann:ai-usage`, fired once the server has settled
 * the credits), on a 402, when the tab regains focus (throttled), and while
 * returning from checkout. There is no polling.
 *
 * Billing is optional: a deploy without the billing functions yields
 * `status === null` and every consumer renders nothing billing-related. A
 * company whose row is still being provisioned (fresh sign-up) keeps
 * `loading` true through a few short retries instead of showing an error.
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
/** Sign-up provisioning usually lands within a second or two; give it this many more tries before calling it an error. */
export const PROVISIONING_RETRY_MS = [2000, 5000];
/** A tab coming back to the front re-reads the snapshot at most this often. */
export const FOCUS_REFRESH_MIN_MS = 30_000;

export const BillingProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { user } = useAuth();
    const signedIn = Boolean(user);
    const [status, setStatus] = useState<BillingStatus | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [billingError, setBillingError] = useState<BillingErrorBody | null>(null);
    const [checkoutOutcome, setCheckoutOutcome] = useState<CheckoutOutcome | null>(() => consumeCheckoutParam());
    const loadSeq = useRef(0);
    const lastLoadAt = useRef(0);
    const provisioningTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const clearProvisioningTimer = useCallback(() => {
        if (provisioningTimer.current !== null) clearTimeout(provisioningTimer.current);
        provisioningTimer.current = null;
    }, []);

    const load = useCallback(async (attempt: number) => {
        const seq = ++loadSeq.current;
        lastLoadAt.current = Date.now();
        clearProvisioningTimer();
        setLoading(true);
        try {
            const next = await getBillingStatus();
            if (seq !== loadSeq.current) return;
            setStatus(next);
            setError(null);
        } catch (err) {
            if (seq !== loadSeq.current) return;
            if (err instanceof BillingProvisioningError && attempt < PROVISIONING_RETRY_MS.length) {
                // Still provisioning: stay in the loading state and ask again shortly.
                provisioningTimer.current = setTimeout(() => { void load(attempt + 1); }, Math.max(PROVISIONING_RETRY_MS[attempt], err.retryAfterMs));
                return;
            }
            setError(err instanceof Error ? err.message : 'Could not load billing status.');
        } finally {
            if (seq === loadSeq.current && provisioningTimer.current === null) setLoading(false);
        }
    }, [clearProvisioningTimer]);

    const refresh = useCallback(() => load(0), [load]);

    // Load once signed in; forget everything on sign-out.
    useEffect(() => {
        if (!signedIn) {
            loadSeq.current++;
            clearProvisioningTimer();
            setStatus(null);
            setBillingError(null);
            setLoading(false);
            return;
        }
        void refresh();
    }, [signedIn, refresh, clearProvisioningTimer]);

    useEffect(() => clearProvisioningTimer, [clearProvisioningTimer]);

    // A metered AI call just settled; the balance it shows is stale.
    useEffect(() => {
        if (!signedIn) return;
        const onAiUsage = () => { void refresh(); };
        window.addEventListener(AI_USAGE_EVENT, onAiUsage);
        return () => window.removeEventListener(AI_USAGE_EVENT, onAiUsage);
    }, [signedIn, refresh]);

    // Coming back to the tab: AI calls from other tabs/devices, webhooks and
    // the daily cron may have moved the balance. Throttled, never polled.
    useEffect(() => {
        if (!signedIn) return;
        const onVisible = () => {
            if (document.visibilityState !== 'visible') return;
            if (Date.now() - lastLoadAt.current < FOCUS_REFRESH_MIN_MS) return;
            void refresh();
        };
        window.addEventListener('focus', onVisible);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            window.removeEventListener('focus', onVisible);
            document.removeEventListener('visibilitychange', onVisible);
        };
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
