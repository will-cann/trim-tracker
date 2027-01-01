/**
 * Photos on extraction run steps (migration 080).
 *   - signed run-photo URLs: round-trip, expiry, tamper resistance
 *   - extraction-run-photos POST validates, scopes by company, caps per step
 *   - extraction-run-photo GET refuses bad links and serves bytes
 *   - missingRequiredPhotos (shared rule) and the Finalize gate in
 *     update-extraction-run (409 PHOTOS_REQUIRED + ROLLBACK, no writes)
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/extractionRunPhotos.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = { text: string; values: unknown[] };
let calls: Call[] = [];
let responders: Array<{ match: RegExp; rows: Record<string, unknown>[] | ((values: unknown[]) => Record<string, unknown>[]) }> = [];

// Transaction client handed out by pool.connect() for update-extraction-run.
let txCalls: Call[] = [];
let txResponders: Array<{ match: RegExp; rows: Record<string, unknown>[] }> = [];
const txClient = {
    query: vi.fn(async (text: string, values: unknown[] = []) => {
        const norm = text.replace(/\s+/g, ' ').trim();
        txCalls.push({ text: norm, values });
        for (const r of txResponders) if (r.match.test(norm)) return { rows: r.rows, rowCount: r.rows.length };
        return { rows: [], rowCount: 0 };
    }),
    release: vi.fn(),
};

vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        calls.push({ text, values });
        for (const r of responders) if (r.match.test(text)) return { rows: typeof r.rows === 'function' ? r.rows(values) : r.rows };
        return { rows: [] };
    },
    pool: { connect: async () => txClient },
}));

const auth = { context: { userId: 'u1', companyId: 'c1', role: 'technician', departments: [] } as Record<string, unknown> | null };
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: async () => auth.context };
});

import { handler as photosHandler } from '../extraction-run-photos';
import { handler as photoHandler } from '../extraction-run-photo';
import { handler as updateRunHandler } from '../update-extraction-run';
import { runPhotoUrl, signRunPhoto, verifyRunPhotoSignature, resetPhotoUrlSecret, PHOTO_URL_TTL_MS } from '../utils/photoUrls';
import { missingRequiredPhotos, photosRequiredBody, PHOTOS_REQUIRED_CODE } from '../../../shared/extraction/runPhotos';

const PHOTO_ID = '11111111-2222-4333-8444-555555555555';
const RUN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const STEP_ID = 'cccccccc-0000-4000-8000-000000000001';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const call = async (h: unknown, req: Record<string, unknown>) =>
    (h as (e: unknown, c: unknown) => Promise<{ statusCode: number; headers?: Record<string, string>; body: string; isBase64Encoded?: boolean }>)(
        { headers: { authorization: 'Bearer x' }, queryStringParameters: null, body: null, ...req },
        {},
    );

const post = (body: Record<string, unknown>) => call(photosHandler, { httpMethod: 'POST', body: JSON.stringify(body) });
const validUpload = () => ({ runId: RUN_ID, runStepId: STEP_ID, mediaType: 'image/jpeg', data: JPEG.toString('base64'), width: 1200, height: 900 });

/** A live run that owns STEP_ID, with `stepPhotos` already on the step. */
function runWithStep(stepPhotos = 0, status = 'active') {
    responders.push(
        { match: /SELECT r\.status, .*FROM extraction_runs r WHERE r\.id = \?::uuid AND r\.company_id = \?/, rows: [{ status, run_level_count: 0 }] },
        { match: /FROM extraction_run_steps s WHERE s\.id = \?::uuid AND s\.run_id = \?::uuid/, rows: [{ id: STEP_ID, photo_count: stepPhotos }] },
        { match: /INSERT INTO extraction_run_photos/, rows: [{ id: PHOTO_ID, run_id: RUN_ID, run_step_id: STEP_ID, width: 1200, height: 900, caption: null, taken_at: new Date('2026-01-02T03:04:05Z') }] },
    );
}

beforeEach(() => {
    calls = [];
    responders = [];
    txCalls = [];
    txResponders = [];
    txClient.query.mockClear();
    txClient.release.mockClear();
    auth.context = { userId: 'u1', companyId: 'c1', role: 'technician', departments: [] };
    process.env.PHOTO_URL_SECRET = 'test-secret';
    resetPhotoUrlSecret();
});

describe('signed run photo URLs', () => {
    it('round-trips through extraction-run-photo and carries the expiry', () => {
        const now = 1_700_000_000_000;
        const url = runPhotoUrl(PHOTO_ID, 'thumb', now);
        const q = new URLSearchParams(url.split('?')[1]);
        expect(url.startsWith('/.netlify/functions/extraction-run-photo?')).toBe(true);
        expect(q.get('id')).toBe(PHOTO_ID);
        expect(q.get('v')).toBe('thumb');
        expect(Number(q.get('exp'))).toBe(now + PHOTO_URL_TTL_MS);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'thumb', Number(q.get('exp')), q.get('sig')!, now)).toBe(true);
    });

    it('rejects expired, tampered, cross-variant and cross-family signatures', async () => {
        const exp = Date.now() + 60_000;
        const sig = signRunPhoto(PHOTO_ID, 'full', exp);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'full', exp, sig)).toBe(true);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'full', exp, sig, exp + 1)).toBe(false);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'thumb', exp, sig)).toBe(false);
        expect(verifyRunPhotoSignature(PHOTO_ID.replace('1', '2'), 'full', exp, sig)).toBe(false);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'full', exp + 1, sig)).toBe(false);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'full', exp, '')).toBe(false);
        // A plant-health photo signature for the same id must not open a run photo.
        const { signPhoto } = await import('../utils/photoUrls');
        expect(verifyRunPhotoSignature(PHOTO_ID, 'full', exp, signPhoto(PHOTO_ID, 'full', exp))).toBe(false);
    });
});

describe('extraction-run-photos POST', () => {
    it('requires auth', async () => {
        auth.context = null;
        const res = await post(validUpload());
        expect(res.statusCode).toBe(401);
    });

    it('validates the payload before touching the database', async () => {
        expect((await post({ ...validUpload(), runId: 'nope' })).statusCode).toBe(400);
        expect((await post({ ...validUpload(), runStepId: 'nope' })).statusCode).toBe(400);
        expect((await post({ ...validUpload(), mediaType: 'image/gif' })).statusCode).toBe(400);
        expect((await post({ ...validUpload(), data: '' })).statusCode).toBe(400);
        expect((await post({ ...validUpload(), data: '!!not base64!!' })).statusCode).toBe(400);
        expect(calls.filter(c => /extraction_run/.test(c.text))).toHaveLength(0);
    });

    it('refuses oversized images with 413', async () => {
        const big = Buffer.alloc(1_800_001, 1).toString('base64');
        const res = await post({ ...validUpload(), data: big });
        expect(res.statusCode).toBe(413);
        expect(calls).toHaveLength(0);
    });

    it("404s a run that isn't the caller's", async () => {
        // No responder → the company-scoped run lookup returns nothing.
        const res = await post(validUpload());
        expect(res.statusCode).toBe(404);
        const lookup = calls.find(c => /FROM extraction_runs r/.test(c.text));
        expect(lookup?.values).toEqual([RUN_ID, 'c1']);
        expect(calls.some(c => /INSERT INTO extraction_run_photos/.test(c.text))).toBe(false);
    });

    it('404s a step that belongs to a different run', async () => {
        responders.push({ match: /FROM extraction_runs r/, rows: [{ status: 'active', run_level_count: 0 }] });
        const res = await post(validUpload());
        expect(res.statusCode).toBe(404);
        expect(JSON.parse(res.body).error).toMatch(/Step not found/);
    });

    it('409s a cancelled run', async () => {
        runWithStep(0, 'cancelled');
        const res = await post(validUpload());
        expect(res.statusCode).toBe(409);
    });

    it('caps a step at six photos', async () => {
        runWithStep(6);
        const res = await post(validUpload());
        expect(res.statusCode).toBe(409);
        expect(JSON.parse(res.body).error).toMatch(/already has 6 photos/);
        expect(calls.some(c => /INSERT INTO extraction_run_photos/.test(c.text))).toBe(false);
    });

    it('stores the bytes scoped to the company and answers with signed URLs', async () => {
        runWithStep(2);
        const res = await post({ ...validUpload(), thumb: JPEG.toString('base64'), caption: '  plates + gauge ', takenAt: '2026-01-02T03:04:05Z' });
        expect(res.statusCode).toBe(201);

        const insert = calls.find(c => /INSERT INTO extraction_run_photos/.test(c.text))!;
        expect(insert).toBeDefined();
        // company_id, run_id, run_step_id, media_type, width, height, byte_size
        expect(insert.values.slice(0, 7)).toEqual(['c1', RUN_ID, STEP_ID, 'image/jpeg', 1200, 900, JPEG.length]);
        expect(insert.values[7]).toBe(JPEG.toString('hex'));
        expect(insert.values[8]).toBe(JPEG.toString('hex'));
        expect(insert.values[9]).toBe('plates + gauge');
        expect(insert.values[10]).toBe('2026-01-02T03:04:05.000Z');
        expect(insert.values[11]).toBe('u1');
        expect(insert.text).toMatch(/'db'/);

        const { photo } = JSON.parse(res.body);
        expect(photo.id).toBe(PHOTO_ID);
        expect(photo.runId).toBe(RUN_ID);
        expect(photo.runStepId).toBe(STEP_ID);
        expect(photo.takenAt).toBe('2026-01-02T03:04:05.000Z');
        const q = new URLSearchParams(photo.thumbUrl.split('?')[1]);
        expect(verifyRunPhotoSignature(PHOTO_ID, 'thumb', Number(q.get('exp')), q.get('sig')!)).toBe(true);
    });

    it('stores a run-level photo when no step is given', async () => {
        responders.push(
            { match: /FROM extraction_runs r/, rows: [{ status: 'active', run_level_count: 1 }] },
            { match: /INSERT INTO extraction_run_photos/, rows: [{ id: PHOTO_ID, run_id: RUN_ID, run_step_id: null, taken_at: new Date() }] },
        );
        const res = await post({ ...validUpload(), runStepId: undefined });
        expect(res.statusCode).toBe(201);
        expect(JSON.parse(res.body).photo.runStepId).toBeNull();
        expect(calls.some(c => /FROM extraction_run_steps s/.test(c.text))).toBe(false);
    });
});

describe('extraction-run-photos GET / DELETE', () => {
    it('lists a run’s photos only when the company owns the run', async () => {
        expect((await call(photosHandler, { httpMethod: 'GET', queryStringParameters: { runId: RUN_ID } })).statusCode).toBe(404);

        responders.push(
            { match: /SELECT id FROM extraction_runs WHERE id = \?::uuid AND company_id = \?/, rows: [{ id: RUN_ID }] },
            { match: /FROM extraction_run_photos WHERE company_id = \? AND run_id = ANY/, rows: [
                { id: PHOTO_ID, run_id: RUN_ID, run_step_id: STEP_ID, taken_at: new Date('2026-01-01T00:00:00Z') },
            ] },
        );
        const res = await call(photosHandler, { httpMethod: 'GET', queryStringParameters: { runId: RUN_ID } });
        expect(res.statusCode).toBe(200);
        const { photos } = JSON.parse(res.body);
        expect(photos).toHaveLength(1);
        expect(photos[0].url).toMatch(/extraction-run-photo\?id=/);
    });

    it('deletes only within the company', async () => {
        const res404 = await call(photosHandler, { httpMethod: 'DELETE', queryStringParameters: { id: PHOTO_ID } });
        expect(res404.statusCode).toBe(404);
        const del = calls.find(c => /DELETE FROM extraction_run_photos/.test(c.text))!;
        expect(del.values).toEqual([PHOTO_ID, 'c1']);

        responders.push({ match: /DELETE FROM extraction_run_photos/, rows: [{ id: PHOTO_ID }] });
        const res = await call(photosHandler, { httpMethod: 'DELETE', queryStringParameters: { id: PHOTO_ID } });
        expect(res.statusCode).toBe(200);
    });
});

describe('extraction-run-photo GET (bytes)', () => {
    it('rejects malformed and unsigned requests without a query', async () => {
        expect((await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: 'x', sig: 'y', exp: '1' } })).statusCode).toBe(400);
        expect((await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: PHOTO_ID, sig: 'bad', exp: String(Date.now() + 1000) } })).statusCode).toBe(403);
        expect(calls).toHaveLength(0);
    });

    it('serves bytes for a valid link', async () => {
        responders.push({ match: /FROM extraction_run_photos p WHERE p\.id = \?::uuid AND p\.storage = 'db'/, rows: [{ media_type: 'image/jpeg', b64: JPEG.toString('base64'), is_thumb: false }] });
        const q = new URLSearchParams(runPhotoUrl(PHOTO_ID, 'full').split('?')[1]);
        const res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: Object.fromEntries(q.entries()) });
        expect(res.statusCode).toBe(200);
        expect(res.isBase64Encoded).toBe(true);
        expect(res.headers?.['Content-Type']).toBe('image/jpeg');
        expect(Buffer.from(res.body, 'base64').equals(JPEG)).toBe(true);
    });

    it('404s a missing photo', async () => {
        const q = new URLSearchParams(runPhotoUrl(PHOTO_ID, 'thumb').split('?')[1]);
        const res = await call(photoHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: Object.fromEntries(q.entries()) });
        expect(res.statusCode).toBe(404);
    });
});

describe('missingRequiredPhotos', () => {
    const steps = [
        { id: 's2', name: 'Press', stepOrder: 2, status: 'pending', requiresPhoto: true, photoMinCount: 2 },
        { id: 's1', name: 'Wash', stepOrder: 1, status: 'completed', requiresPhoto: true },
        { id: 's3', name: 'Dry', stepOrder: 3, status: 'pending', requiresPhoto: false },
        { id: 's4', name: 'Skipped', stepOrder: 4, status: 'skipped', requiresPhoto: true },
    ];

    it('reports required steps short of their minimum, in step order, ignoring skipped ones', () => {
        const missing = missingRequiredPhotos(steps, { s2: 1 });
        expect(missing).toEqual([
            { stepId: 's1', name: 'Wash', stepOrder: 1, have: 0, need: 1 },
            { stepId: 's2', name: 'Press', stepOrder: 2, have: 1, need: 2 },
        ]);
    });

    it('is satisfied once every required step has enough', () => {
        expect(missingRequiredPhotos(steps, new Map([['s1', 1], ['s2', 2]]))).toEqual([]);
        expect(missingRequiredPhotos([], {})).toEqual([]);
    });

    it('builds the 409 body the clients read', () => {
        const body = photosRequiredBody(missingRequiredPhotos(steps, { s2: 1 }));
        expect(body.code).toBe(PHOTOS_REQUIRED_CODE);
        expect(body.error).toContain('Wash (0/1)');
        expect(body.error).toContain('Press (1/2)');
        expect(body.missingSteps).toHaveLength(2);
    });
});

describe('update-extraction-run Finalize gate', () => {
    const put = (body: Record<string, unknown>) => call(updateRunHandler, { httpMethod: 'PUT', body: JSON.stringify(body) });
    const liveRun = () => txResponders.push({
        match: /SELECT \* FROM extraction_runs WHERE id = \$1 AND company_id = \$2 FOR UPDATE/,
        rows: [{ id: RUN_ID, status: 'active', strain: 'GMO', target_product: 'rosin', sources_consumed_at: null }],
    });

    it('refuses completion with 409 PHOTOS_REQUIRED and rolls back before any write', async () => {
        liveRun();
        txResponders.push({
            match: /FROM extraction_run_steps s WHERE s\.run_id = \$1 AND s\.requires_photo = true/,
            rows: [
                { id: STEP_ID, name: 'Press', step_order: 3, status: 'pending', requires_photo: true, photo_min_count: 1, photo_count: 0 },
                { id: 'cccccccc-0000-4000-8000-000000000002', name: 'Wash', step_order: 1, status: 'completed', requires_photo: true, photo_min_count: 1, photo_count: 1 },
            ],
        });

        const res = await put({ id: RUN_ID, status: 'completed', outputs: [{ packageType: 'rosin', quantity: 10, unit: 'g' }] });
        expect(res.statusCode).toBe(409);
        const body = JSON.parse(res.body);
        expect(body.code).toBe('PHOTOS_REQUIRED');
        expect(body.missingSteps).toEqual([{ stepId: STEP_ID, name: 'Press', stepOrder: 3, have: 0, need: 1 }]);
        expect(body.error).toMatch(/Press \(0\/1\)/);

        const texts = txCalls.map(c => c.text);
        expect(texts[0]).toBe('BEGIN');
        expect(texts[texts.length - 1]).toBe('ROLLBACK');
        expect(texts.some(t => /^UPDATE extraction_runs/.test(t))).toBe(false);
        expect(texts.some(t => /INSERT INTO/.test(t))).toBe(false);
        expect(txClient.release).toHaveBeenCalled();
    });

    it('only checks photos when the run is actually completing', async () => {
        liveRun();
        const res = await put({ id: RUN_ID, notes: 'just a note' });
        expect(res.statusCode).not.toBe(409);
        expect(txCalls.some(c => /requires_photo = true/.test(c.text))).toBe(false);
    });

    it('lets a run with every required photo proceed past the gate', async () => {
        liveRun();
        txResponders.push({
            match: /requires_photo = true/,
            rows: [{ id: STEP_ID, name: 'Press', step_order: 3, status: 'pending', requires_photo: true, photo_min_count: 1, photo_count: 1 }],
        });
        const res = await put({ id: RUN_ID, status: 'completed', outputs: [{ packageType: 'rosin', quantity: 10, unit: 'g' }] });
        expect(res.statusCode).not.toBe(409);
        expect(txCalls.some(c => /requires_photo = true/.test(c.text))).toBe(true);
    });
});
