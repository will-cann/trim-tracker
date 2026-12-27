import { fetchWithAuth } from './apiService';
import type {
    AutoReloadConfig,
    AutoReloadPatch,
    BillingErrorBody,
    BillingInvoiceDto,
    BillingStatus,
    CheckoutRequest,
    CheckoutResponse,
    CreditBalance,
    CreditUsageBreakdown,
    PortalResponse,
} from '../../shared/billing/types';
import type { PlanCode } from '../../shared/billing/plans';

/**
 * Client for the billing-* Netlify functions (WS-C). Every call goes through
 * `fetchWithAuth`, so a 402 is broadcast as `neurocann:billing-error` before
 * the caller sees it.
 */

const API_BASE = '/.netlify/functions';

/** Where every billing CTA sends a director. Matches `BillingErrorBody.upgradePath`. */
export const BILLING_SETTINGS_PATH = '/settings?section=billing';

export class BillingApiError extends Error {
    status: number;
    body: BillingErrorBody | null;
    constructor(message: string, status: number, body: BillingErrorBody | null = null) {
        super(message);
        this.name = 'BillingApiError';
        this.status = status;
        this.body = body;
    }
}

async function readJson<T>(response: Response, fallbackMessage: string): Promise<T> {
    if (response.ok) return (await response.json()) as T;
    let body: (Partial<BillingErrorBody> & { error?: string }) | null = null;
    try { body = await response.json(); } catch { /* non-JSON error body */ }
    const message = body?.error || fallbackMessage;
    const billingBody = body && typeof body.code === 'string' ? (body as BillingErrorBody) : null;
    throw new BillingApiError(message, response.status, billingBody);
}

function json(method: 'POST' | 'PATCH', body: unknown): RequestInit {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

/**
 * The server found no billing row and could not create one yet (a sign-up
 * whose provisioning is still in flight). `BillingContext` retries a few times
 * before showing it as an error.
 */
export class BillingProvisioningError extends BillingApiError {
    retryAfterMs: number;
    constructor(message: string, retryAfterMs: number) {
        super(message, 503);
        this.name = 'BillingProvisioningError';
        this.retryAfterMs = retryAfterMs;
    }
}

/** `null` when the deploy has no billing functions yet (404) so the UI degrades to "no billing". */
export async function getBillingStatus(): Promise<BillingStatus | null> {
    const response = await fetchWithAuth(`${API_BASE}/billing-status`);
    if (response.status === 404) return null;
    if (response.status === 503) {
        const body = await response.clone().json().catch(() => null) as { error?: string; provisioning?: boolean; retryAfterMs?: number } | null;
        if (body?.provisioning) {
            throw new BillingProvisioningError(body.error || 'Billing is still being set up.', typeof body.retryAfterMs === 'number' ? body.retryAfterMs : 2000);
        }
    }
    return readJson<BillingStatus>(response, 'Could not load billing status.');
}

export async function startCheckout(req: CheckoutRequest): Promise<CheckoutResponse> {
    const response = await fetchWithAuth(`${API_BASE}/billing-checkout`, json('POST', req));
    return readJson<CheckoutResponse>(response, 'Could not start checkout.');
}

export async function openPortal(): Promise<PortalResponse> {
    const response = await fetchWithAuth(`${API_BASE}/billing-portal`, json('POST', {}));
    return readJson<PortalResponse>(response, 'Could not open the billing portal.');
}

export async function listInvoices(): Promise<BillingInvoiceDto[]> {
    const response = await fetchWithAuth(`${API_BASE}/billing-invoices`);
    if (response.status === 404) return [];
    return readJson<BillingInvoiceDto[]>(response, 'Could not load invoices.');
}

export type CreditUsageResponse = CreditUsageBreakdown & { balance: CreditBalance };

export async function getCreditUsage(from: string, to: string): Promise<CreditUsageResponse> {
    const qs = new URLSearchParams({ from, to });
    const response = await fetchWithAuth(`${API_BASE}/billing-credits?${qs}`);
    return readJson<CreditUsageResponse>(response, 'Could not load credit usage.');
}

export async function updateAutoReload(patch: AutoReloadPatch): Promise<AutoReloadConfig> {
    const response = await fetchWithAuth(`${API_BASE}/billing-credits`, json('PATCH', patch));
    return readJson<AutoReloadConfig>(response, 'Could not save auto-reload settings.');
}

/* ─── Trial intent (pricing page → signup → onboarding) ─── */

export const TRIAL_INTENT_KEY = 'neurocann.trialIntent';

export interface TrialIntent {
    planCode: Extract<PlanCode, 'workspace_monthly' | 'workspace_annual'>;
    metrcSeats: number;
    savedAt: string;
}

export function saveTrialIntent(intent: Omit<TrialIntent, 'savedAt'>): void {
    try {
        sessionStorage.setItem(TRIAL_INTENT_KEY, JSON.stringify({ ...intent, savedAt: new Date().toISOString() }));
    } catch { /* storage unavailable (private mode) — the trial still starts */ }
}

export function readTrialIntent(): TrialIntent | null {
    try {
        const raw = sessionStorage.getItem(TRIAL_INTENT_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<TrialIntent>;
        if (parsed.planCode !== 'workspace_monthly' && parsed.planCode !== 'workspace_annual') return null;
        return {
            planCode: parsed.planCode,
            metrcSeats: Math.max(0, Math.floor(Number(parsed.metrcSeats) || 0)),
            savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date(0).toISOString(),
        };
    } catch {
        return null;
    }
}

export function clearTrialIntent(): void {
    try { sessionStorage.removeItem(TRIAL_INTENT_KEY); } catch { /* ignore */ }
}

export const billingApi = {
    getBillingStatus,
    startCheckout,
    openPortal,
    listInvoices,
    getCreditUsage,
    updateAutoReload,
};
