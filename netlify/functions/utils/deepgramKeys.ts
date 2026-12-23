/**
 * Short-lived Deepgram keys for the browser. With `DEEPGRAM_PROJECT_ID` set,
 * `deepgram-token` mints a key scoped to `usage:write` that dies after
 * `ttlSeconds`, so the long-lived `DEEPGRAM_API_KEY` never reaches a client.
 * Without a project id (or when Deepgram's key API fails) it falls back to
 * the raw key, which is what the endpoint returned before.
 */

export const DEEPGRAM_API_URL = 'https://api.deepgram.com/v1';
export const DEFAULT_TEMP_KEY_TTL_SECONDS = 600;

export interface MintDeepgramKeyInput {
    apiKey: string;
    projectId?: string | null;
    comment?: string;
    ttlSeconds?: number;
    fetchImpl?: typeof fetch;
}

export interface DeepgramKeyResult {
    key: string;
    /** ISO time the key stops working; undefined for the raw-key fallback. */
    expiresAt?: string;
    /** Why the caller got what it got (logged, never sent to the client). */
    source: 'temporary' | 'raw_no_project' | 'raw_mint_failed';
}

export async function mintTemporaryDeepgramKey(input: MintDeepgramKeyInput): Promise<DeepgramKeyResult> {
    const projectId = input.projectId?.trim();
    if (!projectId) return { key: input.apiKey, source: 'raw_no_project' };

    const ttl = Math.max(30, Math.round(input.ttlSeconds ?? DEFAULT_TEMP_KEY_TTL_SECONDS));
    const doFetch = input.fetchImpl ?? fetch;
    try {
        const res = await doFetch(`${DEEPGRAM_API_URL}/projects/${encodeURIComponent(projectId)}/keys`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Token ${input.apiKey}` },
            body: JSON.stringify({
                comment: input.comment ?? 'neurocann temporary stt key',
                scopes: ['usage:write'],
                time_to_live_in_seconds: ttl,
            }),
        });
        if (!res.ok) {
            const detail = (await res.text().catch(() => '')).slice(0, 300);
            console.warn(`[deepgram-keys] key mint failed (${res.status}): ${detail || 'no detail'}; falling back to the raw key`);
            return { key: input.apiKey, source: 'raw_mint_failed' };
        }
        const payload = (await res.json()) as { key?: string; api_key_id?: string; expiration_date?: string };
        if (!payload.key) {
            console.warn('[deepgram-keys] key mint returned no key; falling back to the raw key');
            return { key: input.apiKey, source: 'raw_mint_failed' };
        }
        const expiresAt = payload.expiration_date
            ? new Date(payload.expiration_date).toISOString()
            : new Date(Date.now() + ttl * 1000).toISOString();
        return { key: payload.key, expiresAt, source: 'temporary' };
    } catch (err) {
        console.warn('[deepgram-keys] key mint threw; falling back to the raw key:', err instanceof Error ? err.message : err);
        return { key: input.apiKey, source: 'raw_mint_failed' };
    }
}
