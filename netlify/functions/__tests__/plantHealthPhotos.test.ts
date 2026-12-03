/**
 * Photos on plant health events.
 *   - signed photo URLs: round-trip, expiry, tamper resistance
 *   - plant-health-photos POST validates, stores bytes once, attaches to every event
 *   - plant-health-photo GET refuses bad links and serves bytes for good ones
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/plantHealthPhotos.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = { text: string; values: unknown[] };
let calls: Call[] = [];
let responders: Array<{ match: RegExp; rows: Record<string, unknown>[] | ((values: unknown[]) => Record<string, unknown>[]) }> = [];
vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        calls.push({ text, values });
        for (const r of responders) if (r.match.test(text)) return { rows: typeof r.rows === 'function' ? r.rows(values) : r.rows };
        return { rows: [] };
    },
    pool: {},
}));

const auth = { context: { userId: 'u1', companyId: 'c1', role: 'technician', departments: [] } as Record<string, unknown> | null };
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: async () => auth.context };
});

import { handler as photosHandler } from '../plant-health-photos';
import { handler as photoHandler } from '../plant-health-photo';
import { photoUrl, signPhoto, verifyPhotoSignature, resetPhotoUrlSecret, PHOTO_URL_TTL_MS } from '../utils/photoUrls';

const PHOTO_ID = '11111111-2222-4333-8444-555555555555';
const EVENT_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const EVENT_B = 'aaaaaaaa-0000-4000-8000-000000000002';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const call = async (h: unknown, req: Record<string, unknown>) =>
    (h as (e: unknown, c: unknown) => Promise<{ statusCode: number; headers?: Record<string, string>; body: string; isBase64Encoded?: boolean }>)(
        { headers: { authorization: 'Bearer x' }, queryStringParameters: null, body: null, ...req },
        {},
    );

beforeEach(() => {
    calls = [];
    responders = [];
    process.env.PHOTO_URL_SECRET = 'test-secret';
    resetPhotoUrlSecret();
});

describe('signed photo URLs', () => {
    it('round-trips and carries the expiry in the query string', () => {
        const now = 1_700_000_000_000;
        const url = photoUrl(PHOTO_ID, 'thumb', now);
        const q = new URLSearchParams(url.split('?')[1]);
        expect(url.startsWith('/.netlify/functions/plant-health-photo?')).toBe(true);
        expect(q.get('id')).toBe(PHOTO_ID);
        expect(q.get('v')).toBe('thumb');
        expect(Number(q.get('exp'))).toBe(now + PHOTO_URL_TTL_MS);
        expect(verifyPhotoSignature(PHOTO_ID, 'thumb', Number(q.get('exp')), q.get('sig')!, now)).toBe(true);
    });

    it('rejects expired, tampered and cross-variant signatures', () => {
        const exp = Date.now() + 60_000;
        const sig = signPhoto(PHOTO_ID, 'full', exp);
        expect(verifyPhotoSignature(PHOTO_ID, 'full', exp, sig)).toBe(true);
        expect(verifyPhotoSignature(PHOTO_ID, 'full', exp, sig, exp + 1)).toBe(false);
        expect(verifyPhotoSignature(PHOTO_ID, 'thumb', exp, sig)).toBe(false);
        expect(verifyPhotoSignature(PHOTO_ID.replace('1', '2'), 'full', exp, sig)).toBe(false);
        expect(verifyPhotoSignature(PHOTO_ID, 'full', exp + 1, sig)).toBe(false);
        expect(verifyPhotoSignature(PHOTO_ID, 'full', exp, sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A'))).toBe(false);
        expect(verifyPhotoSignature(PHOTO_ID, 'full', exp, '')).toBe(false);
    });

    it('falls back to a secret derived from the database URL', () => {
        delete process.env.PHOTO_URL_SECRET;
        process.env.DATABASE_URL = 'postgresql://u:p@host/db';
        resetPhotoUrlSecret();
        const exp = Date.now() + 1000;
        const a = signPhoto(PHOTO_ID, 'full', exp);
        process.env.DATABASE_URL = 'postgresql://u:p@other/db';
        resetPhotoUrlSecret();
        expect(signPhoto(PHOTO_ID, 'full', exp)).not.toBe(a);
    });
});

describe('plant-health-photos POST', () => {
    const ownedEvents = (ids: string[], photoCount = 0) => ({
        match: /FROM plant_health_events e WHERE e\.company_id = \? AND e\.id = ANY/,
        rows: ids.map(id => ({ id, photo_count: photoCount })),
    });

    it('requires technician+', async () => {
        auth.context = { userId: 'u1', companyId: 'c1', role: 'viewer', departments: [] };
        const res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ eventIds: [EVENT_A], mediaType: 'image/jpeg', data: JPEG.toString('base64') }) });
        expect(res.statusCode).toBe(403);
        auth.context = { userId: 'u1', companyId: 'c1', role: 'technician', departments: [] };
    });

    it('validates the payload', async () => {
        let res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ mediaType: 'image/jpeg', data: 'AAAA' }) });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toMatch(/eventIds/);

        res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ eventIds: [EVENT_A], mediaType: 'image/gif', data: 'AAAA' }) });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toMatch(/Unsupported image type/);

        res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ eventIds: [EVENT_A], mediaType: 'image/jpeg', data: '' }) });
        expect(res.statusCode).toBe(400);

        const huge = Buffer.alloc(1_800_001, 1).toString('base64');
        res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ eventIds: [EVENT_A], mediaType: 'image/jpeg', data: huge }) });
        expect(res.statusCode).toBe(413);
        expect(calls.length).toBe(0);
    });

    it('refuses events outside the company and events that are full', async () => {
        responders = [ownedEvents([EVENT_A])];
        let res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ eventIds: [EVENT_A, EVENT_B], mediaType: 'image/jpeg', data: JPEG.toString('base64') }) });
        expect(res.statusCode).toBe(404);

        responders = [ownedEvents([EVENT_A], 12)];
        res = await call(photosHandler, { httpMethod: 'POST', body: JSON.stringify({ eventIds: [EVENT_A], mediaType: 'image/jpeg', data: JPEG.toString('base64') }) });
        expect(res.statusCode).toBe(409);
        expect(calls.some(c => /INSERT INTO plant_health_photo_blobs/.test(c.text))).toBe(false);
    });

    it('stores the bytes once and attaches them to every event, returning signed URLs', async () => {
        const thumb = Buffer.from([1, 2, 3]);
        responders = [
            ownedEvents([EVENT_A, EVENT_B]),
            { match: /INSERT INTO plant_health_photo_blobs/, rows: [{ id: 'blob-1' }] },
            { match: /INSERT INTO plant_health_photos/, rows: [{ id: 'ph-a', event_id: EVENT_A }, { id: 'ph-b', event_id: EVENT_B }] },
            { match: /FROM plant_health_photos p JOIN plant_health_photo_blobs b/, rows: [
                { id: 'ph-a', event_id: EVENT_A, caption: 'Top cola', taken_at: '2026-12-01T15:00:00.000Z', width: 1600, height: 1200 },
                { id: 'ph-b', event_id: EVENT_B, caption: 'Top cola', taken_at: '2026-12-01T15:00:00.000Z', width: 1600, height: 1200 },
                { id: 'ph-old', event_id: EVENT_A, caption: null, taken_at: '2026-11-01T15:00:00.000Z', width: 800, height: 600 },
            ] },
        ];
        const res = await call(photosHandler, {
            httpMethod: 'POST',
            body: JSON.stringify({
                eventIds: [EVENT_A, EVENT_B, EVENT_A],
                mediaType: 'image/jpeg',
                data: `data:image/jpeg;base64,${JPEG.toString('base64')}`,
                thumb: thumb.toString('base64'),
                width: 1600, height: 1200, caption: '  Top cola ', takenAt: '2026-12-01T15:00:00Z',
            }),
        });
        expect(res.statusCode).toBe(201);
        const body = JSON.parse(res.body);
        expect(body.photos.map((p: any) => p.id)).toEqual(['ph-a', 'ph-b']);
        expect(body.photos[0].thumbUrl).toMatch(/plant-health-photo\?id=ph-a&v=thumb&exp=\d+&sig=/);
        expect(body.photos[0].url).toMatch(/v=full/);
        expect(body.photos[0].caption).toBe('Top cola');

        const blobInsert = calls.find(c => /INSERT INTO plant_health_photo_blobs/.test(c.text))!;
        expect(blobInsert.values).toEqual(['c1', 'image/jpeg', 1600, 1200, JPEG.length, JPEG.toString('hex'), thumb.toString('hex')]);
        const attach = calls.find(c => /INSERT INTO plant_health_photos/.test(c.text))!;
        expect(attach.values[0]).toBe('c1');
        expect(attach.values[1]).toBe('blob-1');
        expect(attach.values[2]).toBe('Top cola');
        expect(attach.values[3]).toBe('2026-12-01T15:00:00.000Z');
        expect(attach.values).toContainEqual([EVENT_A, EVENT_B]);
        expect(calls.filter(c => /INSERT INTO plant_health_photo_blobs/.test(c.text)).length).toBe(1);
    });

    it('DELETE removes the attachment and an orphaned blob', async () => {
        responders = [{ match: /DELETE FROM plant_health_photos WHERE id = \?/, rows: [{ blob_id: 'blob-1' }] }];
        const res = await call(photosHandler, { httpMethod: 'DELETE', queryStringParameters: { id: 'ph-a' } });
        expect(res.statusCode).toBe(200);
        const orphan = calls.find(c => /DELETE FROM plant_health_photo_blobs b/.test(c.text))!;
        expect(orphan.text).toMatch(/NOT EXISTS \(SELECT 1 FROM plant_health_photos p WHERE p\.blob_id = b\.id\)/);
        expect(orphan.values).toEqual(['blob-1', 'c1']);

        responders = [];
        calls = [];
        const missing = await call(photosHandler, { httpMethod: 'DELETE', queryStringParameters: { id: 'nope' } });
        expect(missing.statusCode).toBe(404);
    });
});

describe('plant-health-photo GET', () => {
    const blobRow = (variant: 'full' | 'thumb') => ({
        match: /SELECT b\.media_type, encode/,
        rows: [{ media_type: 'image/png', b64: JPEG.toString('base64'), is_thumb: variant === 'thumb' }],
    });

    it('refuses missing, expired and forged links without touching the database', async () => {
        const exp = Date.now() + 1000;
        let res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: PHOTO_ID, v: 'full', exp: String(exp) } });
        expect(res.statusCode).toBe(400);
        res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: PHOTO_ID, v: 'full', exp: String(exp - 2000), sig: signPhoto(PHOTO_ID, 'full', exp - 2000) } });
        expect(res.statusCode).toBe(403);
        res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: PHOTO_ID, v: 'full', exp: String(exp), sig: 'forged' } });
        expect(res.statusCode).toBe(403);
        expect(res.headers?.['Cache-Control']).toBe('no-store');
        expect(calls.length).toBe(0);
    });

    it('serves the bytes of a signed link with the owning company resolved from the photo', async () => {
        responders = [
            { match: /SELECT company_id FROM plant_health_photos WHERE id = \?/, rows: [{ company_id: 'c9' }] },
            blobRow('full'),
        ];
        const url = photoUrl(PHOTO_ID, 'full');
        const q = Object.fromEntries(new URLSearchParams(url.split('?')[1]));
        const res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q });
        expect(res.statusCode).toBe(200);
        expect(res.isBase64Encoded).toBe(true);
        expect(res.headers?.['Content-Type']).toBe('image/png');
        expect(res.headers?.['Content-Length']).toBe(String(JPEG.length));
        expect(Buffer.from(res.body, 'base64')).toEqual(JPEG);
        const bytesQuery = calls.find(c => /SELECT b\.media_type, encode/.test(c.text))!;
        expect(bytesQuery.values).toContain('c9');
        expect(bytesQuery.values).toContain(PHOTO_ID);
    });

    it('serves thumbnails as JPEG', async () => {
        responders = [
            { match: /SELECT company_id FROM plant_health_photos WHERE id = \?/, rows: [{ company_id: 'c9' }] },
            blobRow('thumb'),
        ];
        const q = Object.fromEntries(new URLSearchParams(photoUrl(PHOTO_ID, 'thumb').split('?')[1]));
        const res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q });
        expect(res.statusCode).toBe(200);
        expect(res.headers?.['Content-Type']).toBe('image/jpeg');
    });

    it('404s when the photo is gone', async () => {
        const q = Object.fromEntries(new URLSearchParams(photoUrl(PHOTO_ID, 'full').split('?')[1]));
        const res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q });
        expect(res.statusCode).toBe(404);
    });
});
