import { describe, it, expect, vi, beforeEach } from 'vitest';

const queryMock = vi.fn();
const releaseMock = vi.fn();
const connectMock = vi.fn();
const sqlMock = vi.fn();
const resolveContextMock = vi.fn();

vi.mock('../utils/db', () => ({
    pool: { connect: (...a: unknown[]) => connectMock(...a) },
    sql: (strings: TemplateStringsArray, ...values: unknown[]) =>
        sqlMock(strings.join('?').replace(/\s+/g, ' ').trim(), values),
}));

vi.mock('../utils/auth', () => ({
    resolveContext: (...a: unknown[]) => resolveContextMock(...a),
}));

import type { HandlerEvent, HandlerContext, HandlerResponse } from '@netlify/functions';
import {
    seedCultivationPresets,
    provisionDefaultSopsForNewCompany,
} from '../utils/seedCultivationSops';
import { handler as getProcessTemplatesHandler } from '../get-process-templates';
import { CULTIVATION_PRESET_SOPS } from '../../../shared/cultivation/presetSops';

const COMPANY_ID = '11111111-1111-1111-1111-111111111111';

beforeEach(() => {
    queryMock.mockReset();
    releaseMock.mockReset();
    connectMock.mockReset().mockResolvedValue({ query: queryMock, release: releaseMock });
    sqlMock.mockReset();
    resolveContextMock.mockReset().mockResolvedValue({
        userId: 'u1',
        companyId: COMPANY_ID,
        role: 'admin',
        departments: [],
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('seedCultivationPresets', () => {
    it('acquires a per-company advisory lock and inserts all preset SOPs and steps for a new workspace', async () => {
        let nextId = 0;
        queryMock.mockImplementation(async (text: string) => {
            if (text.includes('SELECT name FROM process_templates')) {
                return { rows: [] };
            }
            if (text.includes('INSERT INTO process_templates')) {
                return { rows: [{ id: `tmpl-${++nextId}` }] };
            }
            return { rows: [] };
        });

        const res = await seedCultivationPresets(COMPANY_ID);
        expect(res).toEqual({ inserted: CULTIVATION_PRESET_SOPS.length, skipped: 0 });

        const queries = queryMock.mock.calls.map(([q]) => String(q));
        expect(queries[0]).toBe('BEGIN');
        expect(queries[1]).toContain('pg_advisory_xact_lock');
        expect(queries[queries.length - 1]).toBe('COMMIT');

        const templateInserts = queries.filter(q => q.includes('INSERT INTO process_templates'));
        expect(templateInserts).toHaveLength(CULTIVATION_PRESET_SOPS.length);

        const expectedSteps = CULTIVATION_PRESET_SOPS.reduce((sum, s) => sum + s.steps.length, 0);
        const stepInserts = queries.filter(q => q.includes('INSERT INTO process_steps'));
        expect(stepInserts).toHaveLength(expectedSteps);
        expect(releaseMock).toHaveBeenCalledTimes(1);
    });

    it('is idempotent and skips presets that already exist for the company', async () => {
        const alreadyPresent = CULTIVATION_PRESET_SOPS.slice(0, 3).map(s => ({ name: s.name }));
        let nextId = 0;
        queryMock.mockImplementation(async (text: string) => {
            if (text.includes('SELECT name FROM process_templates')) {
                return { rows: alreadyPresent };
            }
            if (text.includes('INSERT INTO process_templates')) {
                return { rows: [{ id: `tmpl-${++nextId}` }] };
            }
            return { rows: [] };
        });

        const res = await seedCultivationPresets(COMPANY_ID);
        expect(res).toEqual({
            inserted: CULTIVATION_PRESET_SOPS.length - 3,
            skipped: 3,
        });
    });

    it('rolls back and releases the client if an insert fails', async () => {
        queryMock.mockImplementation(async (text: string) => {
            if (text.includes('SELECT name FROM process_templates')) {
                return { rows: [] };
            }
            if (text.includes('INSERT INTO process_templates')) {
                throw new Error('db failure');
            }
            return { rows: [] };
        });

        await expect(seedCultivationPresets(COMPANY_ID)).rejects.toThrow('db failure');
        const queries = queryMock.mock.calls.map(([q]) => String(q));
        expect(queries).toContain('ROLLBACK');
        expect(releaseMock).toHaveBeenCalledTimes(1);
    });
});

describe('provisionDefaultSopsForNewCompany', () => {
    it('fails open when seeding throws (e.g. unmigrated DB)', async () => {
        connectMock.mockRejectedValue(new Error('relation "process_templates" does not exist'));
        const count = await provisionDefaultSopsForNewCompany(COMPANY_ID);
        expect(count).toBe(0);
    });
});

describe('get-process-templates per-domain preset seeding', () => {
    it('seeds cultivation presets when requesting domain=cultivation and none exist yet', async () => {
        sqlMock.mockImplementation(async (text: string) => {
            if (text.includes('SELECT COUNT(*) as count FROM process_templates')) {
                return { rows: [{ count: '0' }] };
            }
            if (text.includes('SELECT * FROM process_templates')) {
                return { rows: [] };
            }
            return { rows: [] };
        });
        let nextId = 0;
        queryMock.mockImplementation(async (text: string) => {
            if (text.includes('SELECT name FROM process_templates')) return { rows: [] };
            if (text.includes('INSERT INTO process_templates')) return { rows: [{ id: `tmpl-${++nextId}` }] };
            return { rows: [] };
        });

        const res = (await getProcessTemplatesHandler(
            {
                httpMethod: 'GET',
                headers: { authorization: 'Bearer test' },
                queryStringParameters: { domain: 'cultivation' },
            } as unknown as HandlerEvent,
            {} as HandlerContext,
            () => {},
        )) as HandlerResponse;

        expect(res.statusCode).toBe(200);
        // Should have checked cultivation presets and seeded via pool
        expect(connectMock).toHaveBeenCalledTimes(1);
        // Should NOT have inserted extraction presets via sql
        expect(sqlMock.mock.calls.some(([q]) => String(q).includes('INSERT INTO process_templates'))).toBe(false);
    });

    it('skips seeding cultivation presets when presets already exist (active or archived)', async () => {
        sqlMock.mockImplementation(async (text: string) => {
            if (text.includes('SELECT COUNT(*) as count FROM process_templates')) {
                return { rows: [{ count: '9' }] };
            }
            if (text.includes('SELECT * FROM process_templates')) {
                return { rows: [] };
            }
            return { rows: [] };
        });

        const res = (await getProcessTemplatesHandler(
            {
                httpMethod: 'GET',
                headers: { authorization: 'Bearer test' },
                queryStringParameters: { domain: 'cultivation' },
            } as unknown as HandlerEvent,
            {} as HandlerContext,
            () => {},
        )) as HandlerResponse;

        expect(res.statusCode).toBe(200);
        expect(connectMock).not.toHaveBeenCalled();
    });
});
