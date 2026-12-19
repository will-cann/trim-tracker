/**
 * suggest-plant-health handler and normalizer tests.
 * Anthropic is mocked via global fetch so no external API calls are made.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const auth = {
    context: { userId: 'u1', companyId: 'c1', role: 'technician', departments: [] } as Record<string, unknown> | null,
};

vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return {
        ...actual,
        resolveContext: vi.fn(async (header?: string) => (header === 'Bearer good' ? auth.context : null)),
    };
});

import { handler, normalizeSuggestion } from '../suggest-plant-health';

const fetchMock = vi.fn();
const realFetch = globalThis.fetch;

function call(
    body: unknown,
    opts: { method?: string; headers?: Record<string, string> } = {},
) {
    return handler(
        {
            httpMethod: opts.method ?? 'POST',
            headers: opts.headers ?? { authorization: 'Bearer good' },
            body: body == null ? null : JSON.stringify(body),
        } as Parameters<typeof handler>[0],
        {} as Parameters<typeof handler>[1],
    ) as Promise<{ statusCode: number; body: string }>;
}

function modelReply(text: string) {
    return {
        ok: true,
        status: 200,
        json: async () => ({ content: [{ type: 'text', text }] }),
        text: async () => '',
    };
}

beforeEach(() => {
    auth.context = { userId: 'u1', companyId: 'c1', role: 'technician', departments: [] };
    process.env.ANTHROPIC_API_KEY = 'test-key';
    delete process.env.CLAUDE_API_KEY;
    delete process.env.HEALTH_VISION_MODEL;
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

describe('normalizeSuggestion', () => {
    it('normalizes contaminant aliases and snaps botrytis rotScore onto 0.5/1/2/3', () => {
        const s = normalizeSuggestion({
            contaminant: 'bud rot',
            rotScore: 1.9,
            severity: 2,
            confidence: 'HIGH',
            summary: 'Grey fuzz visible inside top cola.',
            suggestedNote: 'Grey mold on upper cola, freeze tops.',
        });
        expect(s).toEqual({
            contaminant: 'botrytis',
            rotScore: 2,
            severity: 4,
            confidence: 'high',
            summary: 'Grey fuzz visible inside top cola.',
            suggestedNote: 'Grey mold on upper cola, freeze tops.',
        });
    });

    it('derives rotScore from severity when botrytis omits rotScore', () => {
        const s = normalizeSuggestion({
            contaminant: 'botrytis',
            severity: 5,
            confidence: 'medium',
            summary: 'Entire cola necrotic.',
        });
        expect(s.rotScore).toBe(3);
        expect(s.severity).toBe(5);
    });

    it('clamps severity 1–5 and clears rotScore for non-botrytis issues', () => {
        const s = normalizeSuggestion({
            contaminant: 'PM',
            severity: 9,
            rotScore: 2,
            confidence: 'medium',
            summary: 'White powdery patches on upper fan leaves.',
            suggestedNote: 'PM spots on fan leaves.',
        });
        expect(s).toEqual({
            contaminant: 'powdery_mildew',
            severity: 5,
            rotScore: null,
            confidence: 'medium',
            summary: 'White powdery patches on upper fan leaves.',
            suggestedNote: 'PM spots on fan leaves.',
        });
    });

    it('returns null contaminant for healthy or unknown model values', () => {
        const healthy = normalizeSuggestion({
            contaminant: null,
            severity: 2,
            confidence: 'high',
            summary: 'Canopy looks clean and healthy.',
            suggestedNote: 'Should be ignored.',
        });
        expect(healthy).toEqual({
            contaminant: null,
            severity: null,
            rotScore: null,
            confidence: 'high',
            summary: 'Canopy looks clean and healthy.',
            suggestedNote: null,
        });

        const unknown = normalizeSuggestion({ contaminant: 'mystery_blight', severity: 3 });
        expect(unknown.contaminant).toBeNull();
        expect(unknown.severity).toBeNull();
        expect(unknown.confidence).toBe('low');
    });
});

describe('suggest-plant-health handler', () => {
    it('enforces method, auth, and technician+ role', async () => {
        expect((await call({}, { method: 'GET' })).statusCode).toBe(405);
        expect((await call({ mediaType: 'image/jpeg', data: 'QUJD' }, { headers: {} })).statusCode).toBe(401);

        auth.context = { userId: 'u1', companyId: 'c1', role: 'viewer', departments: [] };
        expect((await call({ mediaType: 'image/jpeg', data: 'QUJD' })).statusCode).toBe(403);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('validates mediaType, base64 payload, size limit, and API key', async () => {
        expect((await call({ mediaType: 'application/pdf', data: 'QUJD' })).statusCode).toBe(400);
        expect((await call({ mediaType: 'image/jpeg', data: '' })).statusCode).toBe(400);
        expect((await call({ mediaType: 'image/jpeg', data: 'not!valid!base64' })).statusCode).toBe(400);

        const oversized = 'A'.repeat(2_500_000);
        expect((await call({ mediaType: 'image/jpeg', data: oversized })).statusCode).toBe(413);

        delete process.env.ANTHROPIC_API_KEY;
        expect((await call({ mediaType: 'image/jpeg', data: 'QUJD' })).statusCode).toBe(500);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the image to Claude Sonnet 5.5 and returns a normalized suggestion', async () => {
        fetchMock.mockResolvedValue(modelReply(JSON.stringify({
            contaminant: 'botrytis',
            rotScore: 1,
            severity: 2,
            confidence: 'high',
            summary: 'Localized brown-grey rot patch inside a dense cola.',
            suggestedNote: 'Early grey mold inside cola, needs QC.',
        })));

        const res = await call({
            mediaType: 'image/jpeg',
            data: 'data:image/jpeg;base64,QUJDRA==',
            strainName: 'Wedding Cake',
            growthPhase: 'flowering',
            isTableRoom: true,
        });
        expect(res.statusCode).toBe(200);
        const body = JSON.parse(res.body);
        expect(body.success).toBe(true);
        expect(body.suggestion).toEqual({
            contaminant: 'botrytis',
            rotScore: 1,
            severity: 2,
            confidence: 'high',
            summary: 'Localized brown-grey rot patch inside a dense cola.',
            suggestedNote: 'Early grey mold inside cola, needs QC.',
        });

        const req = JSON.parse(fetchMock.mock.calls[0][1].body);
        expect(req.model).toBe('claude-sonnet-5-5');
        expect(req.thinking).toEqual({ type: 'between_tools' });
        expect(req.messages[0].content[0]).toEqual({
            type: 'image',
            source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJDRA==' },
        });
        expect(req.messages[0].content[1].text).toContain('Wedding Cake');
        expect(req.messages[0].content[1].text).toContain('0.5–3 scale');
    });

    it('honors HEALTH_VISION_MODEL override', async () => {
        process.env.HEALTH_VISION_MODEL = 'claude-opus-5-5';
        fetchMock.mockResolvedValue(modelReply('{"contaminant":null,"confidence":"low","summary":"Too blurry to identify."}'));

        const res = await call({ mediaType: 'image/png', data: 'QUJD' });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).suggestion.contaminant).toBeNull();
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('claude-opus-5-5');
    });

    it('maps upstream errors and unparseable model responses to 502', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 529, text: async () => 'overloaded' });
        const upstreamErr = await call({ mediaType: 'image/jpeg', data: 'QUJD' });
        expect(upstreamErr.statusCode).toBe(502);
        expect(JSON.parse(upstreamErr.body).error).toContain('AI service 529');

        fetchMock.mockResolvedValue(modelReply('I cannot tell from this image.'));
        const badJson = await call({ mediaType: 'image/jpeg', data: 'QUJD' });
        expect(badJson.statusCode).toBe(502);
    });
});
