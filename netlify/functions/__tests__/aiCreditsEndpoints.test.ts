/**
 * AI endpoints under credit metering. Anthropic / Deepgram are mocked via
 * global fetch; the billing tables are the in-memory fake. Asserts that
 *   - shadow mode changes nothing user-visible and still logs usage
 *   - enforcing with an empty self-serve balance returns 402 BillingErrorBody
 *     (ai-parse on both branches, before any stream starts)
 *   - parse-inbound-menu skips instead of failing
 *   - deepgram-token mints a temporary key when it can and falls back otherwise
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/aiCreditsEndpoints.test.ts
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeDb } from './aiCreditsFakeDb';

const state = vi.hoisted(() => ({
    db: null as unknown as { sql: (...a: any[]) => any; connect: (...a: any[]) => any; query: (...a: any[]) => any },
    contactSql: [] as Array<{ text: string; values: unknown[] }>,
    contactRow: null as Record<string, unknown> | null,
}));

vi.mock('../utils/db', () => ({
    sql: (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        if (text.includes('contact_messages') || text.includes('vendor_menus') || text.includes('vendor_products') || text.includes('FROM users WHERE id')) {
            state.contactSql.push({ text, values });
            if (text.startsWith('SELECT m.id')) return Promise.resolve({ rows: state.contactRow ? [state.contactRow] : [] });
            return Promise.resolve({ rows: [] });
        }
        return state.db.sql(strings, ...values);
    },
    pool: { connect: (...a: unknown[]) => state.db.connect(...a), query: (...a: unknown[]) => state.db.query(...a) },
}));
vi.mock('../utils/auth', () => ({
    resolveContext: vi.fn(async (header?: string) =>
        header === 'Bearer good' ? { userId: 'u1', companyId: 'c1', role: 'director', departments: [] } : null),
    authorize: () => null,
}));
vi.mock('../utils/rateLimit', () => ({ checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock('../utils/sentry', () => ({ withSentry: (h: unknown) => h, captureError: vi.fn() }));
vi.mock('../utils/metrcConnectionStore', () => ({ findConnection: async () => null, activeConnectionCompanyIds: async () => [] }));
vi.mock('../utils/manifestTelemetry', () => ({ recordManifestEvent: vi.fn(async () => true), sessionIdFromHeaders: () => null }));
vi.mock('@netlify/functions', async () => {
    const actual = await vi.importActual<typeof import('@netlify/functions')>('@netlify/functions');
    return { ...actual, stream: <T>(h: T): T => h };
});

import { handler as parseInvoice } from '../parse-invoice';
import { handler as parseInboundMenu } from '../parse-inbound-menu';
import { handler as parseRoomSchematic } from '../parse-room-schematic';
import { handler as aiParse } from '../ai-parse';
import { handler as deepgramToken } from '../deepgram-token';
import { microcreditsForSttSeconds, microcreditsForUsage } from '../../../shared/billing/plans';

type Res = { statusCode: number; headers?: Record<string, string>; body: string | ReadableStream<Uint8Array> };
let db: FakeDb;
const fetchMock = vi.fn();

const enforce = () => { process.env.BILLING_SHADOW_MODE = 'false'; };
const call = (handler: unknown, body: unknown, headers: Record<string, string> = { authorization: 'Bearer good' }) =>
    (handler as (e: unknown, c: unknown) => Promise<Res>)({ httpMethod: 'POST', headers, body: JSON.stringify(body) }, {});
const json = (res: Res) => JSON.parse(res.body as string);

const anthropicJson = (content: unknown[], usage: Record<string, number>, model = 'claude-sonnet-5-5') => ({
    ok: true, status: 200, json: async () => ({ model, content, usage }), text: async () => '',
});

function sse(text: string, usage: { input_tokens: number; cache_read_input_tokens: number; output_tokens: number }): Response {
    const events = [
        ['message_start', { type: 'message_start', message: { usage: { input_tokens: usage.input_tokens, output_tokens: 0, cache_read_input_tokens: usage.cache_read_input_tokens } } }],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: usage.output_tokens } }],
        ['message_stop', { type: 'message_stop' }],
    ] as const;
    const bytes = new TextEncoder().encode(events.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''));
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
    return { ok: true, status: 200, body, text: async () => '', json: async () => ({}) } as unknown as Response;
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
    const reader = stream.getReader();
    const dec = new TextDecoder();
    let out = '';
    for (;;) { const { done, value } = await reader.read(); if (done) break; out += dec.decode(value, { stream: true }); }
    return out;
}

const chatEvent = (streaming: boolean) => ({ message: 'how many plants in flower 1?', streaming, context: { hasActiveSession: false, trimmerProfiles: [], existingEntries: [], harvests: [], humanTasks: [] } });

beforeEach(() => {
    db = new FakeDb();
    state.db = db;
    state.contactSql.length = 0;
    state.contactRow = null;
    delete process.env.BILLING_SHADOW_MODE;
    delete process.env.DEV_BYPASS_AUTH;
    delete process.env.DEEPGRAM_PROJECT_ID;
    process.env.MANIFEST_COMPANY_IDS = 'c1';
    process.env.ANTHROPIC_API_KEY = 'test-key';
    process.env.CLAUDE_API_KEY = 'test-key';
    process.env.DEEPGRAM_API_KEY = 'dg-raw-key';
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('parse-invoice (invoice_parse)', () => {
    const body = { fileName: 'inv.txt', text: 'Invoice 4934\nPre-Roll 20 x 4.50 = 90.00' };

    it('in shadow mode answers as before and logs the call with its tokens', async () => {
        fetchMock.mockResolvedValue(anthropicJson([{ type: 'text', text: '{"invoiceNumber":"4934","lines":[{"description":"Pre-Roll","quantity":20,"unitPrice":4.5}]}' }], { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }));
        const res = await call(parseInvoice, body);
        expect(res.statusCode).toBe(200);
        expect(json(res).invoiceNumber).toBe('4934');
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle).toMatchObject({ workflow: 'invoice_parse', shadow: true, model: 'claude-sonnet-5-5', input_tokens: 1200, output_tokens: 80, user_id: 'u1', company_id: 'c1' });
        expect(settle.metadata.chargedMicrocredits).toBe(microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 1200, outputTokens: 80 }));
    });

    it('returns 402 with a BillingErrorBody before calling Claude when enforcing on an empty self-serve balance', async () => {
        enforce();
        db.account('c1', { subscription_status: 'trialing', trial_ends_at: '2027-01-05T00:00:00.000Z' });
        const res = await call(parseInvoice, body);
        expect(res.statusCode).toBe(402);
        expect(res.headers?.['Content-Type']).toBe('application/json');
        expect(json(res)).toMatchObject({ code: 'INSUFFICIENT_CREDITS', upgradePath: '/settings?section=billing', billing: { subscriptionStatus: 'trialing', trialEndsAt: '2027-01-05T00:00:00.000Z', workflow: 'invoice_parse' } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('charges real grants when enforcing with a balance', async () => {
        enforce();
        db.account('c1');
        const g = db.grant('c1', 'plan_monthly', 1_000_000);
        fetchMock.mockResolvedValue(anthropicJson([{ type: 'text', text: '{"lines":[]}' }], { input_tokens: 1000, output_tokens: 100 }));
        expect((await call(parseInvoice, body)).statusCode).toBe(200);
        const charged = microcreditsForUsage('claude-sonnet-5-5', { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 });
        expect(g.remaining_microcredits).toBe(1_000_000 - charged);
        expect(db.accounts.get('c1')!.cached_microcredit_balance).toBe(1_000_000 - charged);
    });
});

describe('parse-inbound-menu (inbound_menu_parse)', () => {
    beforeEach(() => {
        state.contactRow = { id: 'm1', thread_id: 't1', company_id: 'c1', body_text: 'Blue Dream FF 1lb $800', body_html: null, subject: 'Menu', vendor_id: null };
    });

    it('never fails on no credits: marks the message skipped and returns 200', async () => {
        enforce();
        db.account('c1');
        const res = await call(parseInboundMenu, { messageId: 'm1' });
        expect(res.statusCode).toBe(200);
        expect(json(res)).toMatchObject({ skipped: 'no_credits', code: 'INSUFFICIENT_CREDITS', written: false });
        expect(fetchMock).not.toHaveBeenCalled();
        const update = state.contactSql.find(s => s.text.startsWith('UPDATE contact_messages'))!;
        expect(update).toBeTruthy();
        expect(JSON.parse(String(update.values[0]))).toMatchObject({ status: 'skipped_no_credits' });
        expect(update.values).toContain('m1');
    });

    it('in shadow mode parses and meters the Haiku call', async () => {
        fetchMock.mockResolvedValue(anthropicJson(
            [{ type: 'tool_use', name: 'extract_menu', input: { products: [{ name: 'Blue Dream FF 1lb', strain: 'Blue Dream', inputType: 'fresh_frozen', unit: 'lb', unitSize: 1, unitPrice: 800 }] } }],
            { input_tokens: 600, output_tokens: 120 },
            'claude-haiku-4-5-20251001',
        ));
        const res = await call(parseInboundMenu, { messageId: 'm1' });
        expect(res.statusCode).toBe(200);
        expect(json(res).parsed.products).toHaveLength(1);
        expect(db.ledger.find(l => l.entry_type === 'settle')).toMatchObject({ workflow: 'inbound_menu_parse', shadow: true, model: 'claude-haiku-4-5-20251001', input_tokens: 600, output_tokens: 120 });
    });
});

describe('parse-room-schematic (room_schematic)', () => {
    it('meters the Opus call from the response usage', async () => {
        fetchMock.mockResolvedValue(anthropicJson([{ type: 'text', text: '{"rooms":[{"name":"Flower 1","roomType":"flower","layoutRows":4,"layoutCols":8}]}' }], { input_tokens: 3000, output_tokens: 200 }, 'claude-opus-5-5'));
        const res = await call(parseRoomSchematic, { mediaType: 'image/png', data: 'aGVsbG8=' });
        expect(res.statusCode).toBe(200);
        expect(json(res).rooms[0]).toMatchObject({ name: 'Flower 1', capacity: 32 });
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle).toMatchObject({ workflow: 'room_schematic', model: 'claude-opus-5-5', input_tokens: 3000 });
        expect(settle.metadata.chargedMicrocredits).toBe(microcreditsForUsage('claude-opus-5-5', { inputTokens: 3000, outputTokens: 200 }));
    });
});

describe('ai-parse (ai_chat)', () => {
    it('non-streaming: refuses with 402 before calling Claude when enforcing on an empty balance', async () => {
        enforce();
        db.account('c1');
        const res = await call(aiParse, chatEvent(false));
        expect(res.statusCode).toBe(402);
        expect(json(res)).toMatchObject({ code: 'INSUFFICIENT_CREDITS', upgradePath: '/settings?section=billing', billing: { workflow: 'ai_chat' } });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('streaming: the refusal is a real 402 JSON response, not a stream event, so the client sees response.ok === false', async () => {
        enforce();
        db.account('c1');
        const res = await call(aiParse, chatEvent(true));
        expect(res.statusCode).toBe(402);
        expect(typeof res.body).toBe('string');
        expect(json(res).code).toBe('INSUFFICIENT_CREDITS');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('streaming in shadow mode: streams as before and settles with the summed per-turn usage once the loop ends', async () => {
        fetchMock.mockResolvedValue(sse('There are 40 plants in Flower 1.', { input_tokens: 100, cache_read_input_tokens: 19877, output_tokens: 50 }));
        const res = await call(aiParse, chatEvent(true));
        expect(res.statusCode).toBe(200);
        const lines = (await readAll(res.body as ReadableStream<Uint8Array>)).trim().split('\n').map(l => JSON.parse(l));
        expect(lines.at(-1)).toMatchObject({ type: 'done', message: expect.stringContaining('40 plants') });
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle).toMatchObject({ workflow: 'ai_chat', shadow: true, input_tokens: 100, output_tokens: 50, cache_read_tokens: 19877, user_id: 'u1' });
        expect(settle.model).toMatch(/^claude-/);
        expect(db.ledger.find(l => l.entry_type === 'reserve')!.settled).toBe(true);
    });

    it('non-streaming in shadow mode: answers as before and settles even when Claude errors mid-loop', async () => {
        fetchMock.mockResolvedValueOnce(sse('Hello.', { input_tokens: 10, cache_read_input_tokens: 0, output_tokens: 5 }));
        const ok = await call(aiParse, chatEvent(false));
        expect(ok.statusCode).toBe(200);
        expect(json(ok).message).toContain('Hello');
        expect(db.ledger.filter(l => l.entry_type === 'settle')).toHaveLength(1);

        fetchMock.mockResolvedValueOnce({ ok: false, status: 529, text: async () => '{"error":{"message":"overloaded"}}' });
        const failed = await call(aiParse, chatEvent(false));
        expect(failed.statusCode).toBe(500);
        expect(db.ledger.filter(l => l.entry_type === 'settle')).toHaveLength(2);
        expect(db.ledger.filter(l => l.entry_type === 'reserve' && !l.settled)).toHaveLength(0);
    });
});

describe('deepgram-token (voice_stt)', () => {
    it('without DEEPGRAM_PROJECT_ID returns the raw key as before and meters a 10-minute session estimate', async () => {
        const res = await call(deepgramToken, {});
        expect(res.statusCode).toBe(200);
        expect(json(res)).toEqual({ key: 'dg-raw-key' });
        expect(fetchMock).not.toHaveBeenCalled();
        const settle = db.ledger.find(l => l.entry_type === 'settle')!;
        expect(settle).toMatchObject({ workflow: 'voice_stt', shadow: true });
        expect(settle.metadata.chargedMicrocredits).toBe(microcreditsForSttSeconds(600));
    });

    it('with a project id mints a temporary usage:write key with a 10-minute TTL and returns its expiry', async () => {
        process.env.DEEPGRAM_PROJECT_ID = 'proj-1';
        fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ api_key_id: 'k1', key: 'dg-temp-key', expiration_date: '2026-12-23T02:00:00.000Z' }), text: async () => '' });
        const res = await call(deepgramToken, {});
        expect(res.statusCode).toBe(200);
        expect(json(res)).toEqual({ key: 'dg-temp-key', expiresAt: '2026-12-23T02:00:00.000Z' });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://api.deepgram.com/v1/projects/proj-1/keys');
        expect(init.headers.Authorization).toBe('Token dg-raw-key');
        expect(JSON.parse(init.body)).toMatchObject({ scopes: ['usage:write'], time_to_live_in_seconds: 600 });
    });

    it('falls back to the raw key when Deepgram refuses to mint', async () => {
        process.env.DEEPGRAM_PROJECT_ID = 'proj-1';
        fetchMock.mockResolvedValue({ ok: false, status: 403, text: async () => 'forbidden' });
        expect(json(await call(deepgramToken, {}))).toEqual({ key: 'dg-raw-key' });
        fetchMock.mockRejectedValue(new Error('network down'));
        expect(json(await call(deepgramToken, {}))).toEqual({ key: 'dg-raw-key' });
    });

    it('returns 402 when enforcing on an empty balance', async () => {
        enforce();
        db.account('c1');
        const res = await call(deepgramToken, {});
        expect(res.statusCode).toBe(402);
        expect(json(res)).toMatchObject({ code: 'INSUFFICIENT_CREDITS', billing: { workflow: 'voice_stt' } });
    });
});
