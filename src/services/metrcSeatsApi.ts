/**
 * Metrc Writer seats and personal Metrc connections (self-serve billing, WS-D).
 *
 * - Seats are bought and assigned through `billing-metrc-seats` (WS-C):
 *   GET → MetrcSeatSummary, POST { seats } → ProrationPreview, PATCH { userId, enabled }.
 * - A seated writer connects their *own* Metrc login through `metrc-connection`
 *   with `scope: 'user'`; the company's shared key stays as it was.
 * - Per-member read scoping (licence scope, financials, seat request) goes
 *   through `update-trimmer-profile` (WS-E, plan §2.6).
 *
 * Uses `fetchWithAuth` from apiService and never adds to that file (plan §2.9).
 */
import { fetchWithAuth } from './apiService';
import type {
    BillingErrorBody, MetrcSeatChangeRequest, MetrcSeatChangeResponse, MetrcSeatPreviewRequest, MetrcSeatSummary, ProrationPreview,
} from '../../shared/billing/types';
import type { MetrcConnectionResponse, MetrcConnectRequest } from '../../shared/manifest/metrcConnection';
import type { TrimmerProfile } from '../types/definitions';

const API_BASE = '/.netlify/functions';

/** A refused request, carrying the server's `code` and, for 402s, the billing body. */
export class MetrcSeatsError extends Error {
    readonly status: number;
    readonly code: string | undefined;
    readonly billing: BillingErrorBody | null;
    constructor(status: number, body: Partial<BillingErrorBody> & { error?: string; code?: string }) {
        super(body.error || `Request failed (${status})`);
        this.name = 'MetrcSeatsError';
        this.status = status;
        this.code = body.code;
        this.billing = status === 402 && body.code ? (body as BillingErrorBody) : null;
    }
}

export const isMetrcSeatsError = (err: unknown): err is MetrcSeatsError => err instanceof MetrcSeatsError;

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await fetchWithAuth(`${API_BASE}/${path}`, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new MetrcSeatsError(response.status, body);
    return body as T;
}

// ── Seats (billing-metrc-seats) ────────────────────────────────────────────

/** null when the endpoint is unreachable or refuses, so the Team page can degrade quietly. */
export const getMetrcSeats = async (): Promise<MetrcSeatSummary | null> => {
    try {
        return await request<MetrcSeatSummary>('billing-metrc-seats');
    } catch {
        return null;
    }
};

/** What the subscription would charge now and next invoice at `seats` paid seats. */
export const previewMetrcSeats = (seats: number): Promise<ProrationPreview> =>
    request<ProrationPreview>('billing-metrc-seats', { method: 'POST', body: JSON.stringify({ seats } satisfies MetrcSeatPreviewRequest) });

/** Grant or revoke a named user's Metrc Writer seat; the server buys/releases the paid seat as needed. */
export const setMetrcSeat = (userId: string, enabled: boolean): Promise<MetrcSeatChangeResponse> =>
    request<MetrcSeatChangeResponse>('billing-metrc-seats', { method: 'PATCH', body: JSON.stringify({ userId, enabled } satisfies MetrcSeatChangeRequest) });

// ── Personal Metrc connections (metrc-connection, scope=user) ──────────────

export const connectPersonalMetrc = (req: Omit<MetrcConnectRequest, 'scope'>): Promise<MetrcConnectionResponse> =>
    request<MetrcConnectionResponse>('metrc-connection', { method: 'POST', body: JSON.stringify({ ...req, scope: 'user' } satisfies MetrcConnectRequest) });

export const disconnectPersonalMetrc = (): Promise<MetrcConnectionResponse> =>
    request<MetrcConnectionResponse>('metrc-connection?scope=user', { method: 'DELETE' });

// ── Per-member permissions (update-trimmer-profile, plan §2.6) ─────────────

export interface TeamPermissionsPatch {
    licenseScope?: string[] | null;
    canViewFinancials?: boolean;
    metrcWriteSeatRequested?: boolean;
}

export const updateTeamPermissions = (profileId: string, patch: TeamPermissionsPatch): Promise<TrimmerProfile> =>
    request<TrimmerProfile>('update-trimmer-profile', { method: 'POST', body: JSON.stringify({ profileId, ...patch }) });

export const formatSeatPrice = (cents: number): string => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
