import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { HandlerContext, HandlerEvent } from '@netlify/functions';

const sqlMock = vi.hoisted(() => vi.fn());
const resolveContextMock = vi.hoisted(() => vi.fn());

vi.mock('../utils/db', () => ({ sql: sqlMock }));
vi.mock('../utils/auth', () => ({ resolveContext: resolveContextMock }));
vi.mock('../utils/plantHealthPhotos', () => ({ attachPhotos: vi.fn(async (_c: string, e: unknown[]) => e) }));

import { handler } from '../get-room-layout';

const COMPANY_ID = '00000000-0000-4000-8000-000000000001';
const FULL_TAG = '1A40C030000038B000008955';
const CTX = {} as HandlerContext;

const makeEvent = (qs: Record<string, string> = {}): HandlerEvent => ({
    httpMethod: 'GET',
    headers: { authorization: 'Bearer tok' },
    queryStringParameters: qs,
}) as unknown as HandlerEvent;

beforeEach(() => {
    vi.clearAllMocks();
    resolveContextMock.mockResolvedValue({ userId: 'u1', companyId: COMPANY_ID, role: 'technician' });
});

describe('GET /get-room-layout?tag=…', () => {
    it('returns 401 when unauthorized and 400 when neither roomId nor tag is given', async () => {
        resolveContextMock.mockResolvedValueOnce(null);
        const unauth = await handler(makeEvent({ tag: FULL_TAG }), CTX, () => undefined);
        expect(unauth?.statusCode).toBe(401);

        const missing = await handler(makeEvent({}), CTX, () => undefined);
        expect(missing?.statusCode).toBe(400);
    });

    it('returns queryKind=invalid without hitting the database for non-Metrc input', async () => {
        const res = await handler(makeEvent({ tag: 'not-a-tag' }), CTX, () => undefined);
        expect(res?.statusCode).toBe(200);
        expect(JSON.parse(res!.body!)).toEqual({
            query: 'NOTATAG',
            queryKind: 'invalid',
            matches: [],
        });
        expect(sqlMock).not.toHaveBeenCalled();
    });

    it('looks up a full 24-char Metrc tag scoped to company_id and attaches active issues', async () => {
        sqlMock
            .mockResolvedValueOnce({
                rows: [
                    {
                        id: 'p2',
                        label: 'GEL-F-002',
                        strain_name: 'Gelato',
                        room_id: 'r2',
                        room_name: 'Flower 2',
                        growth_phase: 'flowering',
                        position_row: 2,
                        position_col: 3,
                        plant_health: 75,
                        contaminants: ['botrytis'],
                        vegetative_date: null,
                        flowering_date: '2026-11-10',
                        target_harvest_date: null,
                        tag: FULL_TAG,
                        feed_profile: 'Heavy',
                        default_flowering_days: 63,
                        stretch_trait: 'high',
                    },
                    // Duplicate joined tag row should be deduplicated by plant id
                    {
                        id: 'p2',
                        label: 'GEL-F-002',
                        strain_name: 'Gelato',
                        room_id: 'r2',
                        room_name: 'Flower 2',
                        growth_phase: 'flowering',
                        position_row: 2,
                        position_col: 3,
                        plant_health: 75,
                        contaminants: ['botrytis'],
                        vegetative_date: null,
                        flowering_date: '2026-11-10',
                        target_harvest_date: null,
                        tag: FULL_TAG,
                        feed_profile: 'Heavy',
                        default_flowering_days: 63,
                        stretch_trait: 'high',
                    },
                ],
            })
            .mockResolvedValueOnce({
                rows: [
                    { plant_id: 'p2', contaminant: 'botrytis', severity: 3, observed_at: '2026-12-20T12:00:00.000Z' },
                ],
            });

        const res = await handler(makeEvent({ tag: `  ${FULL_TAG.toLowerCase()}  ` }), CTX, () => undefined);
        expect(res?.statusCode).toBe(200);
        const body = JSON.parse(res!.body!);
        expect(body.query).toBe(FULL_TAG);
        expect(body.queryKind).toBe('full');
        expect(body.matches).toHaveLength(1);
        expect(body.matches[0]).toMatchObject({
            roomId: 'r2',
            roomName: 'Flower 2',
            plant: {
                id: 'p2',
                label: 'GEL-F-002',
                strainName: 'Gelato',
                row: 2,
                col: 3,
                tag: FULL_TAG,
                activeIssues: [{ contaminant: 'botrytis', severity: 3, observedAt: '2026-12-20T12:00:00.000Z' }],
            },
        });
        // Verify companyId was passed into the parameterized query.
        expect(sqlMock.mock.calls[0]).toContain(COMPANY_ID);
        expect(sqlMock.mock.calls[0]).toContain(FULL_TAG);
    });

    it('supports trailing-digit lookup and preserves unplaced plants (row/col null)', async () => {
        sqlMock
            .mockResolvedValueOnce({
                rows: [
                    {
                        id: 'p9',
                        label: FULL_TAG,
                        strain_name: 'Zkittlez',
                        room_id: 'r3',
                        room_name: 'Veg 1',
                        growth_phase: 'vegetative',
                        position_row: null,
                        position_col: null,
                        plant_health: 100,
                        contaminants: [],
                        vegetative_date: '2026-12-01',
                        flowering_date: null,
                        target_harvest_date: null,
                        tag: null,
                        feed_profile: null,
                        default_flowering_days: null,
                        stretch_trait: null,
                    },
                ],
            })
            .mockResolvedValueOnce({ rows: [] });

        const res = await handler(makeEvent({ tag: '8955' }), CTX, () => undefined);
        expect(res?.statusCode).toBe(200);
        const body = JSON.parse(res!.body!);
        expect(body.query).toBe('8955');
        expect(body.queryKind).toBe('suffix');
        expect(body.matches).toHaveLength(1);
        expect(body.matches[0].plant.row).toBeNull();
        expect(body.matches[0].plant.col).toBeNull();
        expect(sqlMock.mock.calls[0]).toContain('%8955');
    });
});
