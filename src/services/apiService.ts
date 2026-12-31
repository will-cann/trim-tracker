import type { RoomLayout, PlantTagLookupResult, PlantHealthEvent, PlantHealthPhoto, PlantHealthSuggestion, HotspotSummary, ParsedRoomSheet, RoomLayoutMeta } from '../types/plantMap';
import type { MetrcSyncStartResponse, MetrcSyncStatus } from '../../shared/manifest/metrcSync';
import type { MetrcConnectionPatch, MetrcConnectionResponse, MetrcConnectionStatus, MetrcConnectRequest } from '../../shared/manifest/metrcConnection';
import type { ManifestAnalyticsResponse } from '../../shared/manifest/telemetry';
import type { TrimSession, CreateTrimSessionDTO, Trimmer, TrimmerProfile, ProposedAction, Harvest, CreateHarvestDTO, HarvestWasteType, HarvestAllocation, HarvestPlantWeight, HarvestBin, BinCureLog, CreateBinDTO, FloweringBatchGroup, Strain, License, SpeechMode, HumanTask, TeamRole, Tag, TagType, TagStats, TagSettings, Package, CreatePackageDTO, MetrcItem, PackageAdjustment, AdjustmentReason, ProductType, ProcessTemplate, StepSupplyRequirement, YieldAverage, BackwardPlan, PlanningSession, PlanTargetInput, StrainYieldOverride, ReportSpec, SavedReport, TaskViewSpec, SavedTaskView, SupplyPool, SupplyItem, SupplyLedgerEntry, SupplyChangeType, SupplyPoolSlug, ContactThread, ApiKey, ApiKeyScope, CreatedApiKey, UserProfile, UpdateProfilePayload } from '../types/definitions';

import type { BugReportCreated, BugReportSubmission, BugReportSummary, BugStatus } from '../../shared/bugReports';
import type { MissingStepPhotos, RunPhoto } from '../../shared/extraction/runPhotos';
import { recordApiFailure } from '../lib/clientErrorLog';

const API_BASE = '/.netlify/functions';

let authToken: string | null = null;

export const setAuthToken = (token: string | null) => {
    authToken = token;
};

export const getAuthToken = () => authToken;

const getAuthHeaders = (): Record<string, string> => {
    if (!authToken) return {};
    return { 'Authorization': `Bearer ${authToken}` };
};

/** Name of the window event fired when any API call answers 402 (billing). */
export const BILLING_ERROR_EVENT = 'neurocann:billing-error';

/**
 * Name of the window event fired when a metered AI call has finished. The
 * server settles the call's credits before it answers, so BillingContext
 * re-reads `billing-status` on this event and the balance shown in Settings →
 * Billing and the credits pill moves without a reload.
 */
export const AI_USAGE_EVENT = 'neurocann:ai-usage';

/**
 * Functions wrapped in `withAiCredits` whose whole response is one JSON body,
 * so the settle has happened by the time `fetch` resolves. `ai-parse` is not
 * here: its streaming reply settles when the stream ends, so `aiParse` fires
 * the event itself.
 */
const METERED_FUNCTIONS = new Set(['generate-report', 'parse-room-schematic', 'parse-vendor-menu', 'match-products-ai', 'deepgram-token']);

const functionName = (url: string): string => url.split('?')[0].split('/').pop() ?? '';

export const notifyAiUsage = (workflow: string): void => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(AI_USAGE_EVENT, { detail: { workflow } }));
};

/**
 * Generic fetch wrapper to handle auth headers.
 *
 * A 402 carries a structured `BillingErrorBody` (shared/billing/types.ts). It is
 * broadcast as a `neurocann:billing-error` window event so BillingContext can
 * surface it (trial expired, out of credits, seat required) without every
 * caller having to know about billing. The response is returned untouched.
 */
export const fetchWithAuth = async (url: string, options: RequestInit = {}) => {
    const authHeaders = getAuthHeaders();
    let response: Response;
    try {
        response = await fetch(url, {
            ...options,
            headers: {
                ...options.headers as Record<string, string>,
                ...authHeaders,
            }
        });
    } catch (err) {
        recordApiFailure(url, 0, err instanceof Error ? err.message : String(err));
        throw err;
    }
    if (!response.ok) recordApiFailure(url, response.status);
    if (response.status === 402 && typeof window !== 'undefined') {
        try {
            const detail = await response.clone().json();
            if (detail && typeof detail === 'object' && typeof detail.code === 'string') {
                window.dispatchEvent(new CustomEvent(BILLING_ERROR_EVENT, { detail }));
            }
        } catch {
            // Not a billing body; leave the response for the caller.
        }
    }
    if (response.ok) {
        const fn = functionName(url);
        if (METERED_FUNCTIONS.has(fn)) notifyAiUsage(fn);
    }
    return response;
};

export const getSession = async (): Promise<TrimSession | null> => {
    try {
        const response = await fetchWithAuth(`${API_BASE}/get-active-session`);
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    }
};

export const createSession = async (data: CreateTrimSessionDTO): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/create-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to create session');
    return await response.json();
};

export const submitSession = async (): Promise<{ success: boolean; rolledOver: number }> => {
    const session = await getSession();
    if (!session) throw new Error('No active session');

    const response = await fetchWithAuth(`${API_BASE}/submit-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id }),
    });
    if (!response.ok) throw new Error('Failed to submit session');
    return await response.json();
};

export const addBatch = async (data: any): Promise<TrimSession> => {
    const session = await getSession();
    if (!session) throw new Error('No active session');

    const response = await fetchWithAuth(`${API_BASE}/add-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...data, sessionId: session.id }),
    });
    if (!response.ok) throw new Error('Failed to add batch');

    return await getSession() as TrimSession;
};

export const updateEntryStrain = async (entryId: string, strain: string): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/update-entry-strain`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, strain }),
    });
    if (!response.ok) throw new Error('Failed to update strain');
    return await getSession() as TrimSession;
};

export const updateEntryWeight = async (entryId: string, type: 'flower' | 'shake' | 'trim' | 'waste', value: number): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/update-entry-weight`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, type, value }),
    });
    if (!response.ok) throw new Error('Failed to update weight');
    return await getSession() as TrimSession;
};

export const addTrimmer = async (entryId: string, trimmer: Omit<Trimmer, 'id'>): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/add-trimmer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, ...trimmer, startTime: trimmer.startTime }),
    });
    if (!response.ok) throw new Error('Failed to add trimmer');
    return await getSession() as TrimSession;
};

export const updateTrimmer = async (entryId: string, trimmerId: string, updates: Partial<Trimmer>): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/update-trimmer`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, trimmerId, updates }),
    });
    if (!response.ok) throw new Error('Failed to update trimmer');
    return await getSession() as TrimSession;
};

export const removeTrimmer = async (entryId: string, trimmerId: string): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/remove-trimmer?entryId=${entryId}&trimmerId=${trimmerId}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to remove trimmer');
    return await getSession() as TrimSession;
};

export const getTrimmerProfiles = async (): Promise<TrimmerProfile[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-trimmer-profiles`);
    if (!response.ok) return [];
    return await response.json();
};

export const addTrimmerProfile = async (name: string, role?: TeamRole, email?: string, departments?: string[]): Promise<TrimmerProfile & { invited?: boolean; inviteUrl?: string; inviteError?: string; emailed?: boolean; emailError?: string }> => {
    const response = await fetchWithAuth(`${API_BASE}/add-trimmer-profile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, role, email, departments }),
    });
    if (!response.ok) throw new Error('Failed to add profile');
    return await response.json();
};

export const updateTrimmerProfile = async (profileId: string, updates: { name?: string; role?: TeamRole; email?: string; status?: string; departments?: string[] }): Promise<TrimmerProfile> => {
    const response = await fetchWithAuth(`${API_BASE}/update-trimmer-profile`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update profile');
    return await response.json();
};

export const deleteTrimmerProfile = async (id: string): Promise<TrimmerProfile[]> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-trimmer-profile?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete profile');
    return await getTrimmerProfiles();
};

export const sendTeamInvite = async (profileId: string): Promise<{ success: boolean; invitedAt: string; inviteUrl?: string; emailed?: boolean; emailError?: string }> => {
    const response = await fetchWithAuth(`${API_BASE}/send-team-invite`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId }),
    });
    if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || 'Failed to send invite');
    }
    return await response.json();
};

export const deleteBatch = async (entryId: string): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-batch?id=${entryId}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete batch');
    return await getSession() as TrimSession;
};

export const submitBatch = async (entryId: string): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/update-entry-status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, status: 'submitted' }),
    });
    if (!response.ok) throw new Error('Failed to submit batch');
    return await getSession() as TrimSession;
};

export const startBatch = async (entryId: string): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/update-entry-status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, status: 'active' }),
    });
    if (!response.ok) throw new Error('Failed to start batch');
    return await getSession() as TrimSession;
};

export const revertBatch = async (entryId: string): Promise<TrimSession> => {
    const response = await fetchWithAuth(`${API_BASE}/update-entry-status`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entryId, status: 'upcoming' }),
    });
    if (!response.ok) throw new Error('Failed to revert batch');
    return await getSession() as TrimSession;
};

/**
 * Structured result from a find_* tool the agent called inside its loop.
 * The backend pushes one entry per find_* tool_use block so the frontend
 * can render the data as an interactive card (PackagesResultCard, etc.)
 * instead of parsing the agent's narrative text.
 */
export interface AiParseToolResult {
    tool: 'find_plants' | 'find_packages' | 'find_human_tasks' | 'find_bins' | 'find_extraction_logs';
    toolUseId: string;
    query: Record<string, unknown>;
    data: unknown;
    isError: boolean;
}

/**
 * aiParse request shape. Adding `onTextDelta` opts into streaming mode:
 * the backend returns an NDJSON stream, we parse it line-by-line, and fire
 * `onTextDelta` for each incremental text chunk as it arrives. The Promise
 * still resolves with the final `{ actions, toolResults, message }` object
 * once the done event arrives, so callers that don't care about streaming
 * can ignore the callback and get the same final shape as before.
 *
 * `abortSignal` lets the caller cancel the in-flight request (e.g. when a
 * new message is sent before the previous one completes). The underlying
 * fetch is aborted and the Promise rejects with the signal's abort reason.
 */
export interface AiParseRequest {
    message?: string;
    csvData?: string;
    transcriptChunks?: string[];
    recentTranscriptHistory?: string[];
    history?: Array<{ role: string; content: string }>;
    /** Optional downscaled photo attached to a chat message (e.g. plant health inspection). */
    image?: { mediaType: string; data: string };
    context: {
        hasActiveSession: boolean;
        sessionId?: string;
        trimmerProfiles: Array<{ id: string; name: string }>;
        existingEntries: Array<{ id: string; harvestName: string; strain: string; status: string }>;
        harvests?: Array<{ id: string; batchId: string; strain: string; status: string }>;
        humanTasks?: Array<{ id: string; title: string; status: string; priority: string; category: string; assignee?: string; location?: string }>;
        activeLicenseNumber?: string;
        screenContext?: string;
    };
    /** Called for each incremental text chunk from the agent. Presence of
     *  this callback opts into streaming mode on the request. */
    onTextDelta?: (delta: string) => void;
    /** Optional AbortSignal for cancelling the request mid-flight. */
    abortSignal?: AbortSignal;
}

export interface AiParseResult {
    actions: ProposedAction[];
    toolResults?: AiParseToolResult[];
    message: string;
}

export const aiParse = async (request: AiParseRequest): Promise<AiParseResult> => {
    const { onTextDelta, abortSignal, ...body } = request;
    const streaming = typeof onTextDelta === 'function';

    const response = await fetchWithAuth(`${API_BASE}/ai-parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, streaming }),
        signal: abortSignal,
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        const detail = err?.detail || err?.error;
        throw new Error(detail ? `AI parsing failed: ${detail}` : `AI parsing failed (${response.status})`);
    }
    // The call ran, so credits were settled (also when the stream ends in an
    // error event) — tell BillingContext once the body has been consumed.
    try {
        return await readAiParseBody(response, streaming, onTextDelta);
    } finally {
        notifyAiUsage('ai_chat');
    }
};

const readAiParseBody = async (response: Response, streaming: boolean, onTextDelta: AiParseRequest['onTextDelta']): Promise<AiParseResult> => {
    // Non-streaming path: old JSON body, parse and return.
    if (!streaming) {
        return (await response.json()) as AiParseResult;
    }

    // Streaming path: NDJSON body. Each line is one event object. Read the
    // ReadableStream, split on newlines, fire onTextDelta for text_delta
    // events, and capture the final done event's payload.
    if (!response.body) {
        throw new Error('AI parsing streaming response has no body');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalPayload: AiParseResult | null = null;
    let streamError: string | null = null;

    const handleLine = (line: string) => {
        if (!line.trim()) return;
        let event: Record<string, unknown>;
        try {
            event = JSON.parse(line);
        } catch {
            return; // malformed line, skip
        }
        switch (event.type) {
            case 'text_delta':
                if (typeof event.text === 'string' && onTextDelta) {
                    onTextDelta(event.text);
                }
                break;
            case 'done':
                finalPayload = {
                    actions: (event.actions as ProposedAction[]) || [],
                    toolResults: event.toolResults as AiParseToolResult[] | undefined,
                    message: (event.message as string) || '',
                };
                break;
            case 'error':
                streamError = (event.error as string) || 'AI parsing stream error';
                break;
        }
    };

    // eslint-disable-next-line no-constant-condition
    while (true) {
        const { done, value } = await reader.read();
        if (value) {
            buffer += decoder.decode(value, { stream: true });
            // Process complete lines. The final partial line (if any) stays
            // in the buffer until the next read.
            let newlineIdx = buffer.indexOf('\n');
            while (newlineIdx !== -1) {
                const line = buffer.slice(0, newlineIdx);
                buffer = buffer.slice(newlineIdx + 1);
                handleLine(line);
                newlineIdx = buffer.indexOf('\n');
            }
        }
        if (done) break;
    }
    // Flush any trailing line left in the buffer.
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);

    if (streamError) throw new Error(streamError);
    if (!finalPayload) {
        throw new Error('AI parsing streaming response ended without a done event');
    }
    return finalPayload;
};

export const getDeepgramToken = async (mode: SpeechMode): Promise<{ key: string }> => {
    const response = await fetchWithAuth(`${API_BASE}/deepgram-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
    });
    if (!response.ok) throw new Error('Failed to get speech token');
    return await response.json();
};

export const getCompletedSessions = async (): Promise<TrimSession[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-completed-sessions`);
    if (!response.ok) return [];
    return await response.json();
};

/** Same as getCompletedSessions but throws on failure, so Reports can show an error instead of "no data". */
export const getCompletedSessionsStrict = async (): Promise<TrimSession[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-completed-sessions`);
    if (!response.ok) throw new Error(`Failed to load trim sessions (${response.status})`);
    return await response.json();
};

// ============================================================================
// HARVEST API
// ============================================================================

export const getHarvests = async (status?: string): Promise<Harvest[]> => {
    const url = status
        ? `${API_BASE}/get-harvests?status=${status}`
        : `${API_BASE}/get-harvests`;
    const response = await fetchWithAuth(url);
    if (!response.ok) return [];
    return await response.json();
};

export const createHarvest = async (data: CreateHarvestDTO): Promise<Harvest> => {
    const response = await fetchWithAuth(`${API_BASE}/create-harvest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to create harvest' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const updateHarvest = async (harvestId: string, updates: Record<string, any>): Promise<Harvest> => {
    const response = await fetchWithAuth(`${API_BASE}/update-harvest`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harvestId, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update harvest');
    return await response.json();
};

export const recordWetWeight = async (harvestId: string, weight: number): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/record-wet-weight`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harvestId, weight }),
    });
    if (!response.ok) throw new Error('Failed to record wet weight');
    return await response.json();
};

export const allocateHarvest = async (harvestId: string, allocations: Array<{ type: string; targetWeight: number }>): Promise<{ allocations: HarvestAllocation[] }> => {
    const response = await fetchWithAuth(`${API_BASE}/allocate-harvest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harvestId, allocations }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to allocate' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const recordHarvestWaste = async (harvestId: string, wasteType: HarvestWasteType, weight: number): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/record-harvest-waste`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harvestId, wasteType, weight }),
    });
    if (!response.ok) throw new Error('Failed to record waste');
    return await response.json();
};

export const convertToTrim = async (allocationId: string): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/convert-to-trim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ allocationId }),
    });
    if (!response.ok) throw new Error('Failed to convert to trim');
    return await response.json();
};

export const deleteHarvest = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-harvest?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete harvest');
};

// ── Plant Weights ──

export const recordPlantWeight = async (
    harvestId: string, plantNumber: number | undefined, weight: number
): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/record-plant-weight`, {
        method: 'POST',
        body: JSON.stringify({ harvestId, plantNumber, weight }),
    });
    if (!response.ok) throw new Error('Failed to record plant weight');
    return await response.json();
};

export const getPlantWeights = async (harvestId: string): Promise<HarvestPlantWeight[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-plant-weights?harvestId=${harvestId}`);
    if (!response.ok) return [];
    return await response.json();
};

export const deletePlantWeight = async (id: string): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-plant-weight?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete plant weight');
    return await response.json();
};

// ── Harvest Day Submit / Approve ──

export const submitHarvestBatch = async (harvestId: string): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/submit-harvest-batch`, {
        method: 'POST',
        body: JSON.stringify({ harvestId }),
    });
    if (!response.ok) throw new Error('Failed to submit harvest batch');
    return await response.json();
};

export const approveHarvestDay = async (harvestIds: string[]): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/approve-harvest-day`, {
        method: 'POST',
        body: JSON.stringify({ harvestIds }),
    });
    if (!response.ok) throw new Error('Failed to approve harvests');
    return await response.json();
};

// ============================================================================
// HARVEST BINS
// ============================================================================

export const getBins = async (params?: { status?: string; harvestId?: string }): Promise<HarvestBin[]> => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.harvestId) query.set('harvestId', params.harvestId);
    const qs = query.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-bins${qs ? `?${qs}` : ''}`);
    if (!response.ok) return [];
    return await response.json();
};

export const createBins = async (harvestId: string, bins: CreateBinDTO[]): Promise<{ bins: HarvestBin[] }> => {
    const response = await fetchWithAuth(`${API_BASE}/create-bin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ harvestId, bins }),
    });
    if (!response.ok) throw new Error('Failed to create bins');
    return await response.json();
};

export const updateBin = async (binId: string, updates: Partial<{ status: string; weight: number; location: string }>): Promise<HarvestBin> => {
    const response = await fetchWithAuth(`${API_BASE}/update-bin`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ binId, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update bin');
    return await response.json();
};

export const logBinCure = async (binId: string, data: {
    action: string;
    notes?: string;
    moistureReading?: number;
    nextActionAt?: string;
}): Promise<BinCureLog> => {
    const response = await fetchWithAuth(`${API_BASE}/log-bin-cure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ binId, ...data }),
    });
    if (!response.ok) throw new Error('Failed to log cure action');
    return await response.json();
};

export const getBinCureLogs = async (binId: string): Promise<BinCureLog[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-bin-cure-logs?binId=${binId}`);
    if (!response.ok) return [];
    return await response.json();
};

export const binToTrim = async (binId: string): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/bin-to-trim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ binId }),
    });
    if (!response.ok) throw new Error('Failed to send bin to trim');
    return await response.json();
};

// ============================================================================
// LICENSES
// ============================================================================

export const getMyLicenses = async (): Promise<License[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-licenses?mine=true`);
    if (!response.ok) return [];
    return await response.json();
};

export const getAllLicenses = async (): Promise<License[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-licenses`);
    if (!response.ok) return [];
    return await response.json();
};

export const createLicense = async (licenseNumber: string, label?: string): Promise<License> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-license`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseNumber, label }),
    });
    if (!response.ok) throw new Error('Failed to create license');
    return await response.json();
};

export const updateLicenseLabel = async (id: string, label: string): Promise<License> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-license`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, label }),
    });
    if (!response.ok) throw new Error('Failed to update license');
    return await response.json();
};

export const deleteLicense = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-license?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete license');
};

// ============================================================================
// LLM PLUGIN API KEYS
// ============================================================================

export const getApiKeys = async (): Promise<ApiKey[]> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-api-keys`);
    if (!response.ok) throw new Error('Failed to fetch API keys');
    return await response.json();
};

export const createApiKey = async (name: string, scopes: ApiKeyScope[]): Promise<CreatedApiKey> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-api-keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, scopes }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to create API key' }));
        throw new Error(err.error || 'Failed to create API key');
    }
    return await response.json();
};

export const revokeApiKey = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-api-keys`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error('Failed to revoke API key');
};

// ============================================================================
// STRAINS
// ============================================================================

export const getStrains = async (): Promise<Strain[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-strains`);
    if (!response.ok) return [];
    return await response.json();
};

export const upsertStrain = async (
    name: string,
    opts?: {
        defaultVegDays?: number | null;
        defaultFloweringDays?: number | null;
        stretchTrait?: string | null;
        notes?: string | null;
        phenotype?: 'sativa' | 'indica' | 'hybrid' | null;
        terpeneTags?: string[] | null;
    },
): Promise<Strain> => {
    const response = await fetchWithAuth(`${API_BASE}/upsert-strain`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ...opts }),
    });
    if (!response.ok) throw new Error('Failed to create strain');
    return await response.json();
};

export const deleteStrain = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-strain?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete strain');
};

// ============================================================================
// HUMAN TASKS API
// ============================================================================

export const getTasks = async (filters?: { status?: string; category?: string; priority?: string }): Promise<HumanTask[]> => {
    const params = new URLSearchParams();
    if (filters?.status) params.set('status', filters.status);
    if (filters?.category) params.set('category', filters.category);
    if (filters?.priority) params.set('priority', filters.priority);
    const qs = params.toString();
    const url = `${API_BASE}/get-tasks${qs ? `?${qs}` : ''}`;

    // Retry once on failure (Neon cold starts can cause first-request timeouts)
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const response = await fetchWithAuth(url);
            if (!response.ok) {
                const msg = await response.text().catch(() => response.statusText);
                throw new Error(`getTasks failed (${response.status}): ${msg}`);
            }
            return await response.json();
        } catch (err) {
            if (attempt === 0) {
                console.warn('[getTasks] First attempt failed, retrying...', err);
                await new Promise(r => setTimeout(r, 1500));
                continue;
            }
            throw err;
        }
    }
    return []; // unreachable, but satisfies TS
};

export const createTask = async (task: Omit<HumanTask, 'id' | 'createdAt' | 'updatedAt' | 'status'>): Promise<HumanTask> => {
    const response = await fetchWithAuth(`${API_BASE}/create-task`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(task),
    });
    if (!response.ok) throw new Error('Failed to create task');
    return await response.json();
};

export const createTasks = async (tasks: Array<Omit<HumanTask, 'id' | 'createdAt' | 'updatedAt' | 'status'>>): Promise<HumanTask[]> => {
    const response = await fetchWithAuth(`${API_BASE}/create-task`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tasks }),
    });
    if (!response.ok) throw new Error('Failed to create tasks');
    const result = await response.json();
    return Array.isArray(result) ? result : [result];
};

export const updateTask = async (taskId: string, updates: Partial<HumanTask>): Promise<HumanTask> => {
    const response = await fetchWithAuth(`${API_BASE}/update-task`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update task');
    return await response.json();
};

export const deleteTask = async (taskId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-task`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId }),
    });
    if (!response.ok) throw new Error('Failed to delete task');
};

// ============================================================================
// PLANT MAP
// ============================================================================

export const getFloweringPlants = async (): Promise<FloweringBatchGroup[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-flowering-plants`);
    if (!response.ok) return [];
    return await response.json();
};

export const getPlantMap = async (phase: string): Promise<Record<string, any>> => {
    try {
        const response = await fetchWithAuth(`${API_BASE}/get-plant-map?phase=${phase}`);
        if (!response.ok) return {};
        return await response.json();
    } catch {
        return {};
    }
};

export interface PlantListQuery {
    /** nursery | vegetative | flowering | harvested; default nursery + vegetative + flowering */
    phases?: string[];
    rooms?: string[];
    strains?: string[];
    /** matches label, strain or room */
    q?: string;
    limit?: number;
    offset?: number;
}

const plantListUrl = (query: PlantListQuery & { group?: string }) => {
    const params = new URLSearchParams();
    if (query.phases?.length) params.set('phases', query.phases.join(','));
    if (query.rooms?.length) params.set('rooms', query.rooms.join(','));
    if (query.strains?.length) params.set('strains', query.strains.join(','));
    if (query.q) params.set('q', query.q);
    if (query.limit) params.set('limit', String(query.limit));
    if (query.offset) params.set('offset', String(query.offset));
    if (query.group) params.set('group', query.group);
    const qs = params.toString();
    return `${API_BASE}/get-plants-list${qs ? `?${qs}` : ''}`;
};

/** One page of plants (server-side filters; total matching count alongside). */
export const getPlantsPage = async (query: PlantListQuery = {}): Promise<{ plants: any[]; total: number }> => {
    try {
        const response = await fetchWithAuth(plantListUrl(query));
        if (!response.ok) return { plants: [], total: 0 };
        const plants = await response.json();
        const total = parseInt(response.headers.get('X-Total-Count') ?? '', 10);
        return { plants, total: Number.isFinite(total) ? total : plants.length };
    } catch {
        return { plants: [], total: 0 };
    }
};

/** One row per room + strain + phase with counts and earliest dates — for the schedule and calendar. */
export const getPlantsSchedule = async (): Promise<any[]> => {
    try {
        const response = await fetchWithAuth(plantListUrl({ phases: ['nursery', 'vegetative', 'flowering'], group: 'room_strain_phase' }));
        if (!response.ok) return [];
        return await response.json();
    } catch {
        return [];
    }
};

/** First page of plants in a phase (older callers). */
export const getPlantsList = async (phase?: string): Promise<any[]> => {
    const { plants } = await getPlantsPage(phase ? { phases: [phase] } : {});
    return plants;
};

export const getRoomMap = async (phase: string, room: string): Promise<Record<string, any>> => {
    try {
        const response = await fetchWithAuth(
            `${API_BASE}/get-room-map?phase=${encodeURIComponent(phase)}&room=${encodeURIComponent(room)}`
        );
        if (!response.ok) return {};
        return await response.json();
    } catch {
        return {};
    }
};

export const getRooms = async (roomType?: string, detail?: boolean): Promise<Array<{ id: string; name: string; room_type: string; capacity: number; square_footage?: number; notes?: string; layout_rows?: number | null; layout_cols?: number | null; equipment?: any[] }>> => {
    try {
        const params = new URLSearchParams();
        if (roomType) params.set('type', roomType);
        if (detail) params.set('detail', 'true');
        const qs = params.toString();
        const url = qs ? `${API_BASE}/get-rooms?${qs}` : `${API_BASE}/get-rooms`;
        const response = await fetchWithAuth(url);
        if (!response.ok) return [];
        return await response.json();
    } catch {
        return [];
    }
};

// ── Facility metrics (metric_snapshots, computed daily) ──

export interface MetricDefinition {
    key: string;
    label: string;
    description: string;
    kind: 'count' | 'gauge' | 'ratio' | 'grams';
    dimension: 'room' | 'phase' | 'strain' | 'issue' | 'status' | null;
    goodWhenUp: boolean | null;
}

export interface MetricPoint { key: string; dimension: string; date: string; value: number }

export interface LatestMetric extends MetricPoint {
    previous: number | null;
    change: number | null;
    changePct: number | null;
}

export interface MetricRun {
    id: string; date: string; trigger: 'schedule' | 'manual' | 'backfill'; status: 'running' | 'succeeded' | 'failed';
    metricsWritten: number; error: string | null; startedAt: string; finishedAt: string | null;
}

export interface MetricsResponse {
    definitions: MetricDefinition[];
    windowDays: number;
    compareDays: number;
    latest: LatestMetric[];
    series: Record<string, MetricPoint[]>;
    runs: MetricRun[];
}

export const getMetrics = async (opts: { keys?: string[]; days?: number; compare?: number } = {}): Promise<MetricsResponse> => {
    const params = new URLSearchParams();
    if (opts.keys?.length) params.set('keys', opts.keys.join(','));
    if (opts.days) params.set('days', String(opts.days));
    if (opts.compare) params.set('compare', String(opts.compare));
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-metrics${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to load metrics');
    return await response.json();
};

export const getManifestAnalytics = async (opts: { days?: number; includeSamples?: boolean } = {}): Promise<ManifestAnalyticsResponse> => {
    const params = new URLSearchParams();
    if (opts.days) params.set('days', String(opts.days));
    if (opts.includeSamples) params.set('includeSamples', 'true');
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-manifest-analytics${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to load manifest analytics');
    return await response.json();
};

/** Recompute one day's snapshot for this company (today by default), or that day and up to 14 days before it. Director+. */
export const computeMetricsNow = async (opts: { date?: string; backfillDays?: number } = {}): Promise<{ ok: boolean; days: number; written: number; failures: Array<{ date: string; key: string; error: string }> }> => {
    const response = await fetchWithAuth(`${API_BASE}/compute-metrics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opts),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        const detail = typeof err.detail === 'string' && err.detail ? err.detail : null;
        const base = err.error || `Failed to compute metrics (${response.status})`;
        const hint = detail && /does not exist/i.test(detail) ? ' Run migrations/068_metric_snapshots.sql on this database.' : '';
        throw new Error(`${base}${detail ? `: ${detail}` : ''}${hint}`);
    }
    return await response.json();
};

export interface SchematicRoom {
    name: string;
    roomType: 'nursery' | 'veg' | 'flower' | 'dry' | 'storage' | 'general' | null;
    layoutRows: number | null;
    layoutCols: number | null;
    capacity: number | null;
    squareFootage: number | null;
    notes: string | null;
}

/** Read a grow-room schematic (photo, PDF or drawing) into room grid proposals. */
export const parseRoomSchematic = async (file: { fileName: string; mediaType: string; data: string }): Promise<{ rooms: SchematicRoom[]; notes: string | null }> => {
    const response = await fetchWithAuth(`${API_BASE}/parse-room-schematic`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(file),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || err.detail || `Could not read the schematic (${response.status})`);
    }
    return await response.json();
};

export const createRoom = async (data: { name: string; roomType?: string; capacity?: number; squareFootage?: number; notes?: string; layoutRows?: number; layoutCols?: number }): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-room`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to create room');
    }
    return response.json();
};

export const updateRoom = async (id: string, updates: { name?: string; roomType?: string; capacity?: number | null; squareFootage?: number | null; notes?: string | null; layoutRows?: number | null; layoutCols?: number | null; layoutMeta?: RoomLayoutMeta | null }): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-room`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...updates }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || 'Failed to update room');
    }
    return response.json();
};

export const deleteRoom = async (id: string): Promise<{ success: boolean; affectedPlants: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-room?id=${id}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Failed to delete room');
    return response.json();
};

export const addRoomEquipment = async (data: { roomId: string; equipmentType: string; name: string; quantity?: number; specs?: Record<string, any> }): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-room-equipment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to add equipment');
    return response.json();
};

export const updateRoomEquipment = async (id: string, updates: { equipmentType?: string; name?: string; quantity?: number; specs?: Record<string, any> }): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-room-equipment`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update equipment');
    return response.json();
};

export const deleteRoomEquipment = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-room-equipment?id=${id}`, { method: 'DELETE' });
    if (!response.ok) throw new Error('Failed to delete equipment');
};

export const executePlantAction = async (payload: {
    action: string;
    plantIds: string[];
    entityType: 'plants' | 'plantbatches';
    placements?: Array<{ plantId: string; row: number; col: number }>;
    targetPhase?: string;
    targetRoomId?: string;
    targetHarvestDate?: string;
    health?: number;
    contaminants?: string[];
    note?: string;
}): Promise<{ success: boolean; action: string; affected: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/plant-actions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Action failed' }));
        throw new Error(err.error);
    }
    return await response.json();
};

// ── Plant mapping: grid positions, health events, hot spots ──

export const getRoomLayout = async (roomId: string): Promise<RoomLayout> => {
    const response = await fetchWithAuth(`${API_BASE}/get-room-layout?roomId=${encodeURIComponent(roomId)}`);
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to load room layout' }));
        // The server's detail is usually the database's own message (e.g. a
        // column from a migration that hasn't been applied) — show it.
        const detail = typeof err.detail === 'string' && err.detail ? err.detail : null;
        const hint = detail && /does not exist/i.test(detail) ? ' This usually means a migration in migrations/ has not been run on this database yet.' : '';
        throw new Error(`${err.error || 'Failed to load room layout'}${detail ? `: ${detail}` : ''}${hint}`);
    }
    return await response.json();
};

export const findPlantByTag = async (tag: string): Promise<PlantTagLookupResult> => {
    const response = await fetchWithAuth(`${API_BASE}/get-room-layout?tag=${encodeURIComponent(tag)}`);
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to look up Metrc tag' }));
        throw new Error(err.error || 'Failed to look up Metrc tag');
    }
    return await response.json();
};

export const setPlantPositions = async (payload: {
    roomId?: string;
    placements?: Array<{ plantId: string; row: number; col: number }>;
    clearPlantIds?: string[];
}): Promise<{ success: boolean; placed: number; cleared: number; bumped: string[] }> => {
    const response = await fetchWithAuth(`${API_BASE}/set-plant-positions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to place plants' }));
        throw new Error(err.error || 'Failed to place plants');
    }
    return await response.json();
};

export const logPlantHealthEvent = async (payload: {
    plantIds?: string[];
    /** Table-cell event (no plant ids): room + cell. */
    roomId?: string;
    strainName?: string;
    contaminant: string;
    severity?: number;
    /** Operator's bud-rot scale 0.5–3; overrides severity when given. */
    rotScore?: number;
    note?: string;
    observedAt?: string;
    row?: number;
    col?: number;
}): Promise<{ success: boolean; created: PlantHealthEvent[]; affected: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/plant-health-events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to log plant health event' }));
        throw new Error(err.error || 'Failed to log plant health event');
    }
    return await response.json();
};

export const resolvePlantHealthEvents = async (payload: {
    eventIds?: string[];
    plantIds?: string[];
    contaminant?: string;
}): Promise<{ success: boolean; resolved: PlantHealthEvent[]; affected: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/plant-health-events`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to resolve plant health event' }));
        throw new Error(err.error || 'Failed to resolve plant health event');
    }
    return await response.json();
};

export const uploadPlantHealthPhoto = async (payload: {
    eventIds: string[];
    mediaType: string;
    /** base64 image bytes (already downscaled client-side) */
    data: string;
    /** base64 JPEG thumbnail */
    thumb?: string | null;
    width?: number | null;
    height?: number | null;
    caption?: string;
    takenAt?: string;
}): Promise<{ success: boolean; photos: PlantHealthPhoto[] }> => {
    const response = await fetchWithAuth(`${API_BASE}/plant-health-photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to upload photo' }));
        throw new Error(err.error || 'Failed to upload photo');
    }
    return await response.json();
};

export const deletePlantHealthPhoto = async (photoId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/plant-health-photos?id=${encodeURIComponent(photoId)}`, { method: 'DELETE' });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to delete photo' }));
        throw new Error(err.error || 'Failed to delete photo');
    }
};

export const suggestPlantHealthFromPhoto = async (payload: {
    mediaType: string;
    data: string;
    strainName?: string;
    growthPhase?: string;
    isTableRoom?: boolean;
}): Promise<PlantHealthSuggestion> => {
    const response = await fetchWithAuth(`${API_BASE}/suggest-plant-health`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to analyze photo' }));
        throw new Error(err.error || 'Failed to analyze photo');
    }
    const body = await response.json();
    return body.suggestion as PlantHealthSuggestion;
};

export const getPlantHealthEvents = async (filters: {
    roomId?: string; plantId?: string; contaminant?: string; status?: 'active' | 'resolved'; days?: number; limit?: number;
} = {}): Promise<PlantHealthEvent[]> => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) {
        if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/plant-health-events${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to load plant health events');
    return await response.json();
};

export const importRoomSheet = async (payload: {
    roomId?: string;
    roomName?: string;
    observedAt: string | null;
    sheet: ParsedRoomSheet;
}): Promise<{ success: boolean; room: { id: string; name: string; created: boolean }; rows: number; cols: number; tables: number; plants: number; events: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/import-room-sheet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.error || err.detail || 'Failed to import room sheet');
    }
    return await response.json();
};

export const getHotspots = async (opts: { days?: number | 'all'; contaminant?: string } = {}): Promise<HotspotSummary> => {
    const params = new URLSearchParams();
    if (opts.days !== undefined) params.set('days', String(opts.days));
    if (opts.contaminant) params.set('contaminant', opts.contaminant);
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-hotspots${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to load hot spots');
    return await response.json();
};

export const createPlanting = async (payload: {
    type: 'batch' | 'plant';
    [key: string]: any;
}): Promise<{ success: boolean; created: any }> => {
    const response = await fetchWithAuth(`${API_BASE}/create-planting`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to create planting' }));
        throw new Error(err.error);
    }
    return await response.json();
};

// ============================================================================
// TAGS
// ============================================================================

export const getTags = async (params?: { status?: string; type?: string; limit?: number }): Promise<Tag[]> => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.type) qs.set('type', params.type);
    if (params?.limit) qs.set('limit', String(params.limit));
    const response = await fetchWithAuth(`${API_BASE}/manage-tags?${qs}`);
    if (!response.ok) return [];
    return await response.json();
};

export const importTags = async (tagNumbers: string[], tagType: TagType = 'plant'): Promise<{ imported: number; skipped: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'import', tagNumbers, tagType }),
    });
    if (!response.ok) throw new Error('Failed to import tags');
    return await response.json();
};

export const assignTag = async (tagId: string, plantId?: string, batchId?: string, packageId?: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'assign', tagId, plantId, batchId, packageId }),
    });
    if (!response.ok) throw new Error('Failed to assign tag');
};

export const unassignTag = async (tagId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unassign', tagId }),
    });
    if (!response.ok) throw new Error('Failed to unassign tag');
};

export const voidTag = async (tagId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'void', tagId }),
    });
    if (!response.ok) throw new Error('Failed to void tag');
};

export const getTagStats = async (): Promise<TagStats> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-tags?action=stats`);
    if (!response.ok) return { total: 0, available: 0, assigned: 0, voided: 0 };
    return await response.json();
};

export const getTagSettings = async (): Promise<TagSettings> => {
    const response = await fetchWithAuth(`${API_BASE}/get-tag-settings`);
    if (!response.ok) return { useTags: false, tagSource: 'auto', tagOnPhase: 'nursery_to_veg', requireBatchTag: false, autoTagPrefix: 'PLT', autoTagCounter: 0 };
    return await response.json();
};

export const updateTagSettings = async (settings: Partial<TagSettings>): Promise<TagSettings> => {
    const response = await fetchWithAuth(`${API_BASE}/update-tag-settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(settings),
    });
    if (!response.ok) throw new Error('Failed to update tag settings');
    return await response.json();
};

// ============================================================================
// PACKAGES
// ============================================================================

export const getPackages = async (filters?: { status?: string; type?: string }): Promise<Package[]> => {
    const params = new URLSearchParams();
    if (filters?.status) params.set('status', filters.status);
    if (filters?.type) params.set('type', filters.type);
    const qs = params.toString();
    const url = `${API_BASE}/get-packages${qs ? `?${qs}` : ''}`;
    const response = await fetchWithAuth(url);
    if (!response.ok) return [];
    return await response.json();
};

export const createPackage = async (data: CreatePackageDTO): Promise<Package> => {
    const response = await fetchWithAuth(`${API_BASE}/create-package`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to create package' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const createPackages = async (packages: CreatePackageDTO[]): Promise<Package[]> => {
    const response = await fetchWithAuth(`${API_BASE}/create-package`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packages }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to create packages' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const updatePackage = async (packageId: string, updates: Partial<Package>): Promise<Package> => {
    const response = await fetchWithAuth(`${API_BASE}/update-package`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageId, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update package');
    return await response.json();
};

export const recordExtraction = async (data: {
    sourcePackageId?: string;
    inputPackageType: string;
    inputQuantity: number;
    outputPackageType: string;
    outputQuantity?: number;
    outputLabel?: string;
    strain: string;
    licenseNumber?: string;
    wasteWeight?: number;
    notes?: string;
}): Promise<{ package: Package | null; log: any }> => {
    const response = await fetchWithAuth(`${API_BASE}/record-extraction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to record extraction' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const getExtractionLogs = async (params?: { type?: string; strain?: string }): Promise<any[]> => {
    const query = new URLSearchParams();
    if (params?.type) query.set('type', params.type);
    if (params?.strain) query.set('strain', params.strain);
    const qs = query.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-extraction-logs${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to fetch extraction logs');
    return await response.json();
};

// ── Product Type Catalog ───────────────────────────────────────────────────

export const getProductTypes = async (options?: { includeInactive?: boolean }): Promise<ProductType[]> => {
    const params = new URLSearchParams();
    if (options?.includeInactive) params.set('includeInactive', '1');
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-product-types${qs ? `?${qs}` : ''}`);
    if (!response.ok) return [];
    return await response.json();
};

export const upsertProductType = async (data: {
    id?: string;
    name: string;
    displayName: string;
    category: 'biomass' | 'intermediate' | 'finished' | 'additive';
    defaultUnit?: string;
    gramWeight?: number | null;
    isCannabis?: boolean;
    processTypes?: string[];
    metrcItemCategory?: string | null;
    isActive?: boolean;
    sortOrder?: number;
}): Promise<ProductType> => {
    const response = await fetchWithAuth(`${API_BASE}/upsert-product-type`, {
        method: data.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to upsert product type' }));
        throw new Error(err.error);
    }
    return await response.json();
};

// ── METRC Items ────────────────────────────────────────────────────────────

export const getMetrcItems = async (licenseNumber?: string): Promise<MetrcItem[]> => {
    const params = new URLSearchParams();
    if (licenseNumber) params.set('licenseNumber', licenseNumber);
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-metrc-items${qs ? `?${qs}` : ''}`);
    if (!response.ok) return [];
    return await response.json();
};

// ── Metrc connection (self-serve T3 key; see docs/metrc-sync.md) ────────────

const metrcConnectionRequest = async (init: RequestInit): Promise<MetrcConnectionResponse> => {
    const response = await fetchWithAuth(`${API_BASE}/metrc-connection`, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
        const err = new Error(body.error || `Request failed (${response.status})`) as Error & { code?: string };
        err.code = body.code;
        throw err;
    }
    return body;
};

/** null when the endpoint is unreachable (e.g. functions not running), so Settings can degrade quietly. */
export const getMetrcConnection = async (): Promise<MetrcConnectionStatus | null> => {
    try {
        const response = await fetchWithAuth(`${API_BASE}/metrc-connection`);
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    }
};

export const connectMetrc = (req: MetrcConnectRequest) =>
    metrcConnectionRequest({ method: 'POST', body: JSON.stringify(req) });

export const updateMetrcConnection = (patch: MetrcConnectionPatch) =>
    metrcConnectionRequest({ method: 'PATCH', body: JSON.stringify(patch) });

export const disconnectMetrc = () => metrcConnectionRequest({ method: 'DELETE' });

// ── Metrc sync (see docs/metrc-sync.md) ──────────────────────────────────────

/** null when the status endpoint is unreachable or refuses, so Settings can degrade quietly. */
export const getMetrcSyncStatus = async (): Promise<MetrcSyncStatus | null> => {
    try {
        const response = await fetchWithAuth(`${API_BASE}/metrc-sync-status`);
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    }
};

export const startMetrcSync = async (dryRun: boolean): Promise<MetrcSyncStartResponse> => {
    const response = await fetchWithAuth(`${API_BASE}/metrc-sync-start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Could not start sync (${response.status})`);
    return body;
};

export const upsertMetrcItem = async (data: {
    name: string;
    licenseNumber: string;
    category: string;
    strain?: string;
    unitOfMeasure?: string;
    packageType?: string;
}): Promise<MetrcItem> => {
    const response = await fetchWithAuth(`${API_BASE}/upsert-metrc-item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to upsert METRC item' }));
        throw new Error(err.error);
    }
    return await response.json();
};

// ── Package Adjustments ────────────────────────────────────────────────────

export const createPackageAdjustment = async (data: {
    packageId: string;
    quantityDelta: number;
    reason: AdjustmentReason;
    notes?: string;
}): Promise<{ adjustment: PackageAdjustment; newQuantity: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/create-package-adjustment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to create adjustment' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const getPackageAdjustments = async (packageId: string): Promise<PackageAdjustment[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-package-adjustments?packageId=${packageId}`);
    if (!response.ok) return [];
    return await response.json();
};

// ── Extraction Equipment ────────────────────────────────────────────────────

export const getExtractionEquipment = async (): Promise<any[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-extraction-equipment`);
    if (!response.ok) throw new Error('Failed to fetch equipment');
    return await response.json();
};

export const createExtractionEquipment = async (data: {
    name: string; equipmentType: string; capacityGrams?: number; capacityUnit?: string; notes?: string;
}): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/create-extraction-equipment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to create equipment');
    return await response.json();
};

export const updateExtractionEquipment = async (id: string, updates: Record<string, any>): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/update-extraction-equipment`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update equipment');
    return await response.json();
};

export const deleteExtractionEquipment = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-extraction-equipment`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error('Failed to delete equipment');
};

// ── Process Templates ───────────────────────────────────────────────────────

export const getProcessTemplates = async (domain?: string): Promise<ProcessTemplate[]> => {
    const params = new URLSearchParams();
    if (domain) params.set('domain', domain);
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-process-templates${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to fetch process templates');
    return await response.json();
};

export const saveProcessTemplate = async (data: {
    id?: string; name: string; description?: string; processType: string;
    domain?: string; phaseDurations?: Record<string, number>;
    acceptedInputs?: string[]; producibleOutputs?: string[]; standardBatchSizeG?: number;
    steps: {
        stepOrder: number; name: string; description?: string;
        inputType?: string; outputType?: string; equipmentType?: string;
        expectedYieldPct?: number; estDurationHours?: number; estHandsOnHours?: number; isOptional?: boolean;
        // Cultivation fields
        track?: string; phase?: string; phaseWeek?: number; phaseDay?: number;
        isSpan?: boolean; spanEndWeek?: number; envTargets?: Record<string, any>;
        taskCategory?: string; onCompleteAction?: { type: string; data: Record<string, any> };
        requiresSupplies?: string[]; isCritical?: boolean; recurrence?: { everyWeeks?: number };
        // Step requirements (migrations 047 / 080)
        requiresWeight?: boolean; weightUnit?: string; requiresTimestamp?: boolean;
        requiresPhoto?: boolean; photoPrompt?: string; photoMinCount?: number;
        supplyRequirements?: { supplyItemId: string; quantityPer: number }[];
    }[];
}): Promise<{ id: string }> => {
    const response = await fetchWithAuth(`${API_BASE}/save-process-template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to save process template');
    return await response.json();
};

export const deleteProcessTemplate = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-process-template`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error('Failed to delete process template');
};

// ── Extraction Runs ─────────────────────────────────────────────────────────

export const getExtractionRuns = async (status?: string): Promise<any[]> => {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    const response = await fetchWithAuth(`${API_BASE}/get-extraction-runs?${params}`);
    if (!response.ok) throw new Error('Failed to fetch extraction runs');
    return response.json();
};

export const createExtractionRun = async (data: {
    templateId: string;
    name: string;
    strain?: string;
    targetProduct?: string;
    sourcePackageIds?: string[];
    sourcePackageQuantities?: Record<string, number>;
    plannedStart?: string;
    stepEquipment?: Record<number, string>;
    notes?: string;
    status?: 'planned' | 'active';
    inputMaterial?: string;
    sourcePlanningSessionId?: string;
    /** Run-kind settings stored on `extraction_runs.spec` (pre-roll cone size etc.). */
    spec?: object | null;
}): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/create-extraction-run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to create extraction run');
    return response.json();
};

export interface FinalizeRunOutput {
    packageType: string;
    quantity: number;
    unit?: string;
    label?: string;
    strain?: string;
    licenseNumber?: string;
    notes?: string;
}

export interface FinalizeRunCheckIn {
    stepId: string;
    value: number;
    unit?: string;
}

export interface UpdateExtractionRunData {
    status?: 'planned' | 'active' | 'completed' | 'cancelled';
    name?: string;
    strain?: string;
    notes?: string;
    // Finish Run modal fields — only used when status='completed'.
    // outputs[] tells the backend what packages to create; checkIns[] back-fills
    // any weight entries the operator left blank during the run.
    outputs?: FinalizeRunOutput[];
    checkIns?: FinalizeRunCheckIn[];
    /** Grams of material lost during the run; recorded on the first output package and its extraction log. */
    wasteG?: number;
    /** Supplies consumed by the run (cones, tubes …), debited from supply_items with a ledger row. */
    supplies?: FinalizeRunSupply[];
}

export interface FinalizeRunSupply {
    supplyItemId: string;
    quantity: number;
    notes?: string;
}

export interface PrerollRunSetup {
    templates: Record<'preroll' | 'preroll_infused', {
        id: string;
        name: string;
        product: 'preroll' | 'preroll_infused';
        acceptedInputs: string[];
        steps: Array<{ id: string; stepOrder: number; name: string; requiresWeight: boolean; weightUnit: string | null }>;
    }>;
    products: Array<{ name: 'preroll' | 'preroll_infused'; displayName: string; gramWeight: number }>;
    coneSupplies: Array<{ id: string; name: string; unit: string; quantityOnHand: number; parLevel: number | null; sizeG: number | null }>;
    sourcePackages: Array<{ id: string; label: string; packageType: string; strain: string | null; quantity: number; unit: string; licenseNumber: string | null }>;
    infusionPackages: Array<{ id: string; label: string; packageType: string; strain: string | null; quantity: number; unit: string; licenseNumber: string | null }>;
    openRuns: Array<{
        id: string; name: string; strain: string | null; status: 'planned' | 'active';
        targetProduct: string | null; spec: Record<string, unknown> | null;
        startedAt: string | null; createdAt: string; inputGrams: number; sourceCount: number;
        fillStepId: string | null;
    }>;
}

/** Everything the Pre-roll run sheet needs; seeds the company's pre-roll SOP / products / cone items on first use. */
export const getPrerollRunSetup = async (): Promise<PrerollRunSetup> => {
    const response = await fetchWithAuth(`${API_BASE}/preroll-run-setup`);
    if (!response.ok) throw new Error('Failed to load pre-roll setup');
    return response.json();
};

/**
 * update-extraction-run refused the change. `code` is set for refusals the UI
 * handles specially: PHOTOS_REQUIRED carries the steps still missing photos.
 */
export class ExtractionRunError extends Error {
    code: string | null;
    missingSteps: MissingStepPhotos[];
    constructor(message: string, code: string | null = null, missingSteps: MissingStepPhotos[] = []) {
        super(message);
        this.name = 'ExtractionRunError';
        this.code = code;
        this.missingSteps = missingSteps;
    }
}

export const updateExtractionRun = async (id: string, data: UpdateExtractionRunData): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/update-extraction-run`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...data }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to update extraction run' }));
        throw new ExtractionRunError(
            err.error || 'Failed to update extraction run',
            typeof err.code === 'string' ? err.code : null,
            Array.isArray(err.missingSteps) ? err.missingSteps : [],
        );
    }
    return response.json();
};

// ── Extraction run photos (migration 080) ───────────────────────────────────

export const uploadExtractionRunPhoto = async (payload: {
    runId: string;
    /** Omit for a run-level photo. */
    runStepId?: string | null;
    mediaType: string;
    /** base64 image bytes (already downscaled client-side) */
    data: string;
    /** base64 JPEG thumbnail */
    thumb?: string | null;
    width?: number | null;
    height?: number | null;
    caption?: string;
    takenAt?: string;
}): Promise<{ success: boolean; photo: RunPhoto }> => {
    const response = await fetchWithAuth(`${API_BASE}/extraction-run-photos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to upload photo' }));
        throw new Error(err.error || 'Failed to upload photo');
    }
    return await response.json();
};

export const getExtractionRunPhotos = async (runId: string): Promise<RunPhoto[]> => {
    const response = await fetchWithAuth(`${API_BASE}/extraction-run-photos?runId=${encodeURIComponent(runId)}`);
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to load photos' }));
        throw new Error(err.error || 'Failed to load photos');
    }
    const body = await response.json();
    return Array.isArray(body.photos) ? body.photos : [];
};

export const deleteExtractionRunPhoto = async (photoId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/extraction-run-photos?id=${encodeURIComponent(photoId)}`, { method: 'DELETE' });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to delete photo' }));
        throw new Error(err.error || 'Failed to delete photo');
    }
};

export const updateRunStep = async (id: string, data: Record<string, any>): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/update-run-step`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...data }),
    });
    if (!response.ok) throw new Error('Failed to update run step');
    return response.json();
};

export interface AmendedExtractionRunSource {
    packageId: string;
    quantityUsed: number | null;
    label: string | null;
    packageType: string | null;
    strain: string | null;
    packageQuantity: number | null;
}

export interface AmendedExtractionRunResult {
    runId: string;
    runName: string;
    status: string;
    sources: AmendedExtractionRunSource[];
}

export const amendExtractionRunInputs = async (data: {
    runId: string;
    addedSourcePackageIds: string[];
    addedSourcePackageQuantities?: Record<string, number>;
}): Promise<AmendedExtractionRunResult> => {
    const response = await fetchWithAuth(`${API_BASE}/amend-extraction-run-inputs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to amend extraction run inputs');
    return response.json();
};

export interface SyncUserResponse {
    ok?: boolean;
    role?: string;
    departments?: string[];
    /** Present for companies with a billing row (self-serve trial / subscription). */
    billingSummary?: {
        billingMode: string;
        subscriptionStatus: string;
        trialEndsAt: string | null;
        creditBalance: number;
        metrcWriteSeat: boolean;
    } | null;
}

export const syncUser = async (data: {
    name?: string;
    email?: string;
    /** Plan the visitor picked on /pricing before signing up; remembered on the billing row. */
    trialIntent?: { planCode: 'workspace_monthly' | 'workspace_annual'; metrcSeats: number };
}): Promise<SyncUserResponse> => {
    const response = await fetchWithAuth(`${API_BASE}/sync-user`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    return response.json();
};

// ── User profile (Settings → Profile) ───────────────────────────────────────

export const getProfile = async (): Promise<UserProfile> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-profile`);
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to load profile' }));
        throw new Error(err.error || 'Failed to load profile');
    }
    const data = await response.json();
    return data.profile as UserProfile;
};

// ── Bug reports ─────────────────────────────────────────────────────────────

export const reportBug = async (submission: BugReportSubmission): Promise<BugReportCreated> => {
    const response = await fetchWithAuth(`${API_BASE}/report-bug`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(submission),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to send the report' }));
        throw new Error(err.error || 'Failed to send the report');
    }
    const data = await response.json();
    return data.report as BugReportCreated;
};

export const getBugReports = async (status?: BugStatus): Promise<BugReportSummary[]> => {
    const q = status ? `?status=${encodeURIComponent(status)}` : '';
    const response = await fetchWithAuth(`${API_BASE}/report-bug${q}`);
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to load bug reports' }));
        throw new Error(err.error || 'Failed to load bug reports');
    }
    const data = await response.json();
    return data.reports as BugReportSummary[];
};

export const updateBugReportStatus = async (id: string, status: BugStatus): Promise<BugReportSummary> => {
    const response = await fetchWithAuth(`${API_BASE}/report-bug`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to update the report' }));
        throw new Error(err.error || 'Failed to update the report');
    }
    const data = await response.json();
    return data.report as BugReportSummary;
};

export const updateProfile = async (payload: UpdateProfilePayload): Promise<UserProfile> => {
    const response = await fetchWithAuth(`${API_BASE}/manage-profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to update profile' }));
        throw new Error(err.error || 'Failed to update profile');
    }
    const data = await response.json();
    return data.profile as UserProfile;
};

export const deletePackage = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-package?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete package');
};

// ── Reports ─────────────────────────────────────────────────────────────────

export const generateReport = async (prompt: string, conversationHistory?: Array<{ role: string; content: string }>): Promise<{ spec?: ReportSpec; data?: Record<string, any>[]; message?: string; error?: string }> => {
    const response = await fetchWithAuth(`${API_BASE}/generate-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, conversationHistory }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to generate report' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const getSavedReports = async (): Promise<SavedReport[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-saved-reports`);
    if (!response.ok) throw new Error('Failed to fetch saved reports');
    return await response.json();
};

export const saveReport = async (data: { id?: string; title: string; description?: string; spec: ReportSpec; pinned?: boolean }): Promise<SavedReport> => {
    const response = await fetchWithAuth(`${API_BASE}/save-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to save report' }));
        throw new Error(err.error);
    }
    return await response.json();
};

export const deleteReport = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-saved-report?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete report');
};

// ============================================================================
// SAVED TASK VIEWS
// ============================================================================

export const getSavedTaskViews = async (): Promise<SavedTaskView[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-saved-task-views`);
    if (!response.ok) throw new Error('Failed to fetch saved task views');
    return await response.json();
};

export const saveTaskView = async (data: { id?: string; title: string; spec: TaskViewSpec; pinned?: boolean }): Promise<SavedTaskView> => {
    const response = await fetchWithAuth(`${API_BASE}/save-task-view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to save task view');
    return await response.json();
};

export const deleteTaskView = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-task-view?id=${id}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete task view');
};

// ============================================================================
// ORDERING / VENDORS
// ============================================================================

export const getVendors = async (): Promise<any[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-vendors`);
    if (!response.ok) return [];
    return await response.json();
};

export const createVendor = async (data: {
    name: string; contactName?: string; contactEmail?: string; contactPhone?: string;
    leadTimeDays?: number; orderCadenceDays?: number; notes?: string;
    vendorType?: 'consumables' | 'biomass' | 'both';
    strainsGrown?: string[];
    qualityNotes?: string;
    preferredUnits?: string;
    licenseNumber?: string;
    preferredChannel?: 'email' | 'sms';
}): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/create-vendor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to create vendor');
    return await response.json();
};

export const updateVendor = async (vendorId: string, updates: Record<string, any>): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/update-vendor`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendorId, ...updates }),
    });
    if (!response.ok) throw new Error('Failed to update vendor');
    return await response.json();
};

export const deleteVendor = async (vendorId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-vendor?vendorId=${vendorId}`, {
        method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete vendor');
};

export const sendSupplierEmail = async (data: {
    vendorId: string;
    subject: string;
    bodyText: string;
    bodyHtml?: string;
    threadId?: string;
}): Promise<{
    threadId: string;
    messageId: string;
    fromAddress: string;
    replyToAddress: string;
    messageIdHeader: string;
}> => {
    const response = await fetchWithAuth(`${API_BASE}/send-supplier-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw new Error(detail?.error || 'Failed to send supplier email');
    }
    return await response.json();
};

// Sentinel so SupplierDetail can render "Messaging not enabled yet" cleanly when the
// contact-threads endpoints return 404 (e.g., pre-deploy).
export class ContactThreadsUnavailableError extends Error {
    constructor() { super('contact-threads-unavailable'); }
}


export const getVendorProducts = async (vendorId?: string): Promise<any[]> => {
    const url = vendorId
        ? `${API_BASE}/get-vendor-products?vendorId=${vendorId}`
        : `${API_BASE}/get-vendor-products`;
    const response = await fetchWithAuth(url);
    if (!response.ok) return [];
    return await response.json();
};

export const upsertVendorProduct = async (data: {
    vendorId: string; productId?: string; name: string; brand?: string; category?: string;
    sku?: string; unitSize?: string; caseSize?: number; unitPrice?: number; casePrice?: number;
    menuId?: string; isActive?: boolean;
}): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/upsert-vendor-product`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to save vendor product');
    return await response.json();
};

// ============================================================================
// CONTACT THREADS
// ============================================================================

export const getContactThreads = async (vendorId?: string): Promise<ContactThread[]> => {
    const url = vendorId
        ? `${API_BASE}/get-contact-threads?vendorId=${vendorId}`
        : `${API_BASE}/get-contact-threads`;
    const response = await fetchWithAuth(url);
    if (!response.ok) return [];
    return await response.json();
};

export const getContactThread = async (id: string): Promise<ContactThread | null> => {
    const response = await fetchWithAuth(`${API_BASE}/get-contact-thread?id=${id}`);
    if (!response.ok) return null;
    return await response.json();
};

export const getStores = async (): Promise<any[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-stores`);
    if (!response.ok) return [];
    return await response.json();
};

export const saveStore = async (data: {
    storeId?: string; name: string; posStoreId?: string; address?: string;
    vaultCapacityNotes?: string; isActive?: boolean;
}): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/save-store`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to save store');
    return await response.json();
};

export const getOrders = async (filters?: { vendorId?: string; status?: string }): Promise<any[]> => {
    const params = new URLSearchParams();
    if (filters?.vendorId) params.set('vendorId', filters.vendorId);
    if (filters?.status) params.set('status', filters.status);
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-orders${qs ? `?${qs}` : ''}`);
    if (!response.ok) return [];
    return await response.json();
};

export const getOrderDetail = async (orderId: string): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/get-order-detail?orderId=${orderId}`);
    if (!response.ok) throw new Error('Failed to fetch order');
    return await response.json();
};

export const saveOrder = async (data: {
    orderId?: string; vendorId: string; status?: string; expectedDelivery?: string; notes?: string;
    lines?: Array<{
        storeId: string; vendorProductId: string; autoSuggestedQty?: number;
        finalQty: number; unitPrice?: number; notes?: string;
    }>;
}): Promise<any> => {
    const response = await fetchWithAuth(`${API_BASE}/save-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to save order');
    return await response.json();
};

export const parseVendorMenu = async (data: {
    fileName: string; fileContent: string; fileType: 'text' | 'pdf' | 'image';
}): Promise<{ vendorName?: string; products: any[]; message?: string }> => {
    const response = await fetchWithAuth(`${API_BASE}/parse-vendor-menu`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to parse menu' }));
        throw new Error(err.error || err.detail || 'Failed to parse menu');
    }
    return await response.json();
};

export const bulkSaveVendorProducts = async (data: {
    vendorId?: string; vendorName?: string; fileName?: string; products: any[];
}): Promise<{ vendorId: string; inserted: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/bulk-save-vendor-products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to save products');
    return await response.json();
};

export interface SalesImportRow {
    productSku: string;
    productName?: string;
    saleDate: string;
    unitsSold: number;
    revenue?: number;
    onHand?: number;
}

export const importSalesCsv = async (data: {
    storeId: string; fileName?: string; rows: SalesImportRow[];
}): Promise<{ rowsImported: number; dateMin: string | null; dateMax: string | null; inventoryUpdated: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/import-sales-csv`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Failed to import sales' }));
        throw new Error(err.error || 'Failed to import sales');
    }
    return await response.json();
};

export interface OrderSuggestion {
    storeId: string;
    vendorProductId: string;
    sku: string | null;
    velocityPerDay: number;
    trend: 'accelerating' | 'stable' | 'declining' | 'unknown';
    onHand: number;
    coverageDays: number;
    suggestedQty: number;
    status: 'red' | 'yellow' | 'green' | 'gray';
    reasoning: string;
}

export const getOrderSuggestions = async (vendorId: string, windowWeeks?: number): Promise<{
    vendorId: string; vendorName: string; windowWeeks: number; coverageDays: number; suggestions: OrderSuggestion[];
}> => {
    const params = new URLSearchParams({ vendorId });
    if (windowWeeks) params.set('windowWeeks', String(windowWeeks));
    const response = await fetchWithAuth(`${API_BASE}/get-order-suggestions?${params}`);
    if (!response.ok) throw new Error('Failed to fetch order suggestions');
    return await response.json();
};

export interface UnmatchedSku {
    sku: string;
    productName: string | null;
    units60d: number;
    revenue60d: number;
    storeCount: number;
}

export const getUnmatchedSkus = async (limit?: number): Promise<{ unmatched: UnmatchedSku[] }> => {
    const params = new URLSearchParams();
    if (limit) params.set('limit', String(limit));
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-unmatched-skus${qs ? `?${qs}` : ''}`);
    if (!response.ok) throw new Error('Failed to fetch unmatched SKUs');
    return await response.json();
};

export interface AiMatch {
    sku: string;
    vendorProductId: string | null;
    confidence: number;
    reasoning: string;
}

export const matchProductsAi = async (data: {
    unmatched: Array<{ sku: string; productName?: string; units60d?: number }>;
    vendorId?: string;
}): Promise<{ matches: AiMatch[] }> => {
    const response = await fetchWithAuth(`${API_BASE}/match-products-ai`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'AI matching failed' }));
        throw new Error(err.error || err.detail || 'AI matching failed');
    }
    return await response.json();
};

export const saveProductAliases = async (aliases: Array<{
    sku: string; vendorProductId: string; source?: string; confidence?: number;
}>): Promise<{ inserted: number }> => {
    const response = await fetchWithAuth(`${API_BASE}/save-product-aliases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aliases }),
    });
    if (!response.ok) throw new Error('Failed to save aliases');
    return await response.json();
};

export const clearSalesData = async (): Promise<{
    salesDeleted: number; inventoryDeleted: number; importsDeleted: number; aiAliasesDeleted: number;
}> => {
    const response = await fetchWithAuth(`${API_BASE}/clear-sales-data`, {
        method: 'POST',
    });
    if (!response.ok) throw new Error('Failed to clear sales data');
    return await response.json();
};

// ── Supply Inventory ─────────────────────────────────────────────────────

export const getSupplyPools = async (): Promise<SupplyPool[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-supply-pools`);
    if (!response.ok) throw new Error('Failed to fetch supply pools');
    return await response.json();
};

export const getSupplyItems = async (poolSlug?: SupplyPoolSlug, belowPar?: boolean): Promise<SupplyItem[]> => {
    const params = new URLSearchParams();
    if (poolSlug) params.set('poolSlug', poolSlug);
    if (belowPar) params.set('belowPar', 'true');
    const response = await fetchWithAuth(`${API_BASE}/get-supply-items?${params}`);
    if (!response.ok) throw new Error('Failed to fetch supply items');
    return await response.json();
};

export const saveSupplyItem = async (item: Partial<SupplyItem> & { poolSlug: string; name: string }): Promise<SupplyItem> => {
    const response = await fetchWithAuth(`${API_BASE}/save-supply-item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
    });
    if (!response.ok) throw new Error('Failed to save supply item');
    return await response.json();
};

export const deleteSupplyItem = async (itemId: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-supply-item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId }),
    });
    if (!response.ok) throw new Error('Failed to delete supply item');
};

export const supplyLedgerEntry = async (data: {
    itemId: string;
    changeType: SupplyChangeType;
    quantity: number;
    notes?: string;
    referenceType?: string;
    referenceId?: string;
}): Promise<{ item: SupplyItem; entry: SupplyLedgerEntry }> => {
    const response = await fetchWithAuth(`${API_BASE}/supply-ledger-entry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('Failed to create supply ledger entry');
    return await response.json();
};

export const getSupplyLedger = async (itemId?: string, poolSlug?: string): Promise<SupplyLedgerEntry[]> => {
    const params = new URLSearchParams();
    if (itemId) params.set('itemId', itemId);
    if (poolSlug) params.set('poolSlug', poolSlug);
    const response = await fetchWithAuth(`${API_BASE}/get-supply-ledger?${params}`);
    if (!response.ok) throw new Error('Failed to fetch supply ledger');
    return await response.json();
};

// ── Yield Averages ──────────────────────────────────────────────────────────

export const getYieldAverages = async (filters?: {
    strain?: string; inputType?: string; outputType?: string; since?: string;
}): Promise<YieldAverage[]> => {
    const params = new URLSearchParams();
    if (filters?.strain) params.set('strain', filters.strain);
    if (filters?.inputType) params.set('inputType', filters.inputType);
    if (filters?.outputType) params.set('outputType', filters.outputType);
    if (filters?.since) params.set('since', filters.since);
    const qs = params.toString();
    const response = await fetchWithAuth(`${API_BASE}/get-yield-averages${qs ? `?${qs}` : ''}`);
    if (!response.ok) return [];
    return await response.json();
};

// ── Step Supply Requirements ────────────────────────────────────────────────

export const getStepSupplyRequirements = async (templateId: string): Promise<StepSupplyRequirement[]> => {
    const response = await fetchWithAuth(`${API_BASE}/get-step-supply-requirements?templateId=${templateId}`);
    if (!response.ok) return [];
    return await response.json();
};

// ── Demand-Backward Planning ────────────────────────────────────────────────

export const planBackward = async (params: {
    targets: Array<{ outputType: string; quantity: number; unit?: string; strain?: string | null }>;
}): Promise<BackwardPlan> => {
    const response = await fetchWithAuth(`${API_BASE}/plan-backward`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Planning failed' }));
        throw new Error(err.error || 'Planning failed');
    }
    return await response.json();
};

// ── Planning Sessions ───────────────────────────────────────────────────────

export const getPlanningSessions = async (status?: string): Promise<PlanningSession[]> => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const response = await fetchWithAuth(`${API_BASE}/get-planning-sessions${qs}`);
    if (!response.ok) throw new Error('Failed to fetch planning sessions');
    return await response.json();
};

export const getPlanningSession = async (id: string): Promise<PlanningSession> => {
    const response = await fetchWithAuth(`${API_BASE}/get-planning-sessions?id=${encodeURIComponent(id)}`);
    if (!response.ok) throw new Error('Failed to fetch planning session');
    return await response.json();
};

export const savePlanningSession = async (payload: {
    id?: string;
    name: string;
    // `variety` passes through to the planning_sessions.targets JSONB column
    // unchanged — the server doesn't inspect it. On load, the client-side
    // solver re-expands the variety spec against the current strain catalog.
    targets: PlanTargetInput[];
    plan?: BackwardPlan | null;
    status?: 'draft' | 'scheduled' | 'archived';
    notes?: string;
}): Promise<PlanningSession> => {
    const response = await fetchWithAuth(`${API_BASE}/save-planning-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Save failed' }));
        throw new Error(err.error || 'Save failed');
    }
    return await response.json();
};

export const deletePlanningSession = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-planning-session`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error('Failed to delete planning session');
};

// ── Strain Yield Overrides ──────────────────────────────────────────────────

export const getStrainYields = async (filter?: { strain?: string; templateId?: string }): Promise<StrainYieldOverride[]> => {
    const qs = new URLSearchParams();
    if (filter?.strain) qs.set('strain', filter.strain);
    if (filter?.templateId) qs.set('templateId', filter.templateId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const response = await fetchWithAuth(`${API_BASE}/get-strain-yields${suffix}`);
    if (!response.ok) throw new Error('Failed to fetch strain yields');
    return await response.json();
};

export const saveStrainYield = async (payload: {
    id?: string;
    strain: string;
    templateId: string;
    inputType: string;
    outputType: string;
    yieldPct: number;
    notes?: string;
}): Promise<StrainYieldOverride> => {
    const response = await fetchWithAuth(`${API_BASE}/save-strain-yield`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({ error: 'Save failed' }));
        throw new Error(err.error || 'Save failed');
    }
    return await response.json();
};

export const deleteStrainYield = async (id: string): Promise<void> => {
    const response = await fetchWithAuth(`${API_BASE}/delete-strain-yield`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
    });
    if (!response.ok) throw new Error('Failed to delete strain yield');
};

export const apiService = {
    setAuthToken,
    getSession,
    createSession,
    submitSession,
    addBatch,
    updateEntryStrain,
    updateEntryWeight,
    addTrimmer,
    updateTrimmer,
    removeTrimmer,
    getTrimmerProfiles,
    addTrimmerProfile,
    updateTrimmerProfile,
    deleteTrimmerProfile,
    sendTeamInvite,
    deleteBatch,
    submitBatch,
    startBatch,
    revertBatch,
    getCompletedSessions,
    aiParse,
    getDeepgramToken,
    // Harvest
    getHarvests,
    createHarvest,
    updateHarvest,
    recordWetWeight,
    allocateHarvest,
    recordHarvestWaste,
    convertToTrim,
    deleteHarvest,
    recordPlantWeight,
    getPlantWeights,
    deletePlantWeight,
    submitHarvestBatch,
    approveHarvestDay,
    // Bins
    getBins,
    createBins,
    updateBin,
    logBinCure,
    getBinCureLogs,
    binToTrim,
    // Licenses
    getMyLicenses,
    getAllLicenses,
    createLicense,
    updateLicenseLabel,
    deleteLicense,
    // LLM plugin API keys
    getApiKeys,
    createApiKey,
    revokeApiKey,
    // Strains
    getStrains,
    upsertStrain,
    deleteStrain,
    // Human Tasks
    getTasks,
    createTask,
    createTasks,
    updateTask,
    deleteTask,
    // Plant Map
    getFloweringPlants,
    getPlantMap,
    getPlantsList,
    getPlantsPage,
    getPlantsSchedule,
    getRoomMap,
    getRooms,
    createRoom,
    updateRoom,
    parseRoomSchematic,
    getMetrics,
    getManifestAnalytics,
    computeMetricsNow,
    getCompletedSessionsStrict,
    deleteRoom,
    addRoomEquipment,
    updateRoomEquipment,
    deleteRoomEquipment,
    executePlantAction,
    createPlanting,
    getRoomLayout,
    findPlantByTag,
    setPlantPositions,
    logPlantHealthEvent,
    resolvePlantHealthEvents,
    getPlantHealthEvents,
    uploadPlantHealthPhoto,
    deletePlantHealthPhoto,
    suggestPlantHealthFromPhoto,
    getHotspots,
    importRoomSheet,
    // Tags
    getTags,
    importTags,
    assignTag,
    unassignTag,
    voidTag,
    getTagStats,
    getTagSettings,
    updateTagSettings,
    // Packages
    getPackages,
    createPackage,
    createPackages,
    updatePackage,
    deletePackage,
    // Product Type Catalog
    getProductTypes,
    upsertProductType,
    // METRC Items
    getMetrcItems,
    upsertMetrcItem,
    // Metrc connection + sync
    getMetrcConnection,
    connectMetrc,
    updateMetrcConnection,
    disconnectMetrc,
    getMetrcSyncStatus,
    startMetrcSync,
    // Package Adjustments
    createPackageAdjustment,
    getPackageAdjustments,
    // Extraction
    recordExtraction,
    getExtractionLogs,
    // Extraction equipment
    getExtractionEquipment,
    createExtractionEquipment,
    updateExtractionEquipment,
    deleteExtractionEquipment,
    // Process templates
    getProcessTemplates,
    saveProcessTemplate,
    deleteProcessTemplate,
    // Extraction runs
    getExtractionRuns,
    createExtractionRun,
    updateExtractionRun,
    getPrerollRunSetup,
    updateRunStep,
    amendExtractionRunInputs,
    uploadExtractionRunPhoto,
    getExtractionRunPhotos,
    deleteExtractionRunPhoto,
    // User sync
    syncUser,
    // User profile
    getProfile,
    updateProfile,
    // Bug reports
    reportBug,
    getBugReports,
    updateBugReportStatus,
    // Reports
    generateReport,
    getSavedReports,
    saveReport,
    deleteReport,
    getSavedTaskViews,
    saveTaskView,
    deleteTaskView,
    // Ordering
    getVendors,
    createVendor,
    updateVendor,
    deleteVendor,
    sendSupplierEmail,
    getVendorProducts,
    upsertVendorProduct,
    getContactThreads,
    getContactThread,
    getStores,
    saveStore,
    getOrders,
    getOrderDetail,
    saveOrder,
    parseVendorMenu,
    bulkSaveVendorProducts,
    importSalesCsv,
    getOrderSuggestions,
    getUnmatchedSkus,
    matchProductsAi,
    saveProductAliases,
    clearSalesData,
    // Demand-backward planning
    planBackward,
    getPlanningSessions,
    getPlanningSession,
    savePlanningSession,
    deletePlanningSession,
    getStrainYields,
    saveStrainYield,
    deleteStrainYield,
    // Yield averages
    getYieldAverages,
    // Step supply requirements
    getStepSupplyRequirements,
    // Supply inventory
    getSupplyPools,
    getSupplyItems,
    saveSupplyItem,
    deleteSupplyItem,
    supplyLedgerEntry,
    getSupplyLedger,
};
