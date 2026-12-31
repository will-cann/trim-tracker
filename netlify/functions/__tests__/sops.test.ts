/**
 * SOPs v2 handler (`sops`) and the import normaliser (`import-sop`):
 *   - request parsing (title / department / content)
 *   - role gates: technicians read, managers stay in their departments,
 *     company-wide needs a director
 *   - publish refuses with the builder's own problem sentences, and snapshots
 *     a version in one transaction
 *   - missing tables → 503 (migration 077 pending)
 *   - normalizeImport tolerates sloppy model output
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/sops.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = { text: string; values: unknown[] };
let calls: Call[] = [];
let responders: Array<{ match: RegExp; rows?: Record<string, unknown>[]; throws?: { code: string } }> = [];
let txQueries: Array<{ text: string; values?: unknown[] }> = [];

vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        calls.push({ text, values });
        for (const r of responders) {
            if (!r.match.test(text)) continue;
            if (r.throws) throw Object.assign(new Error(`pg ${r.throws.code}`), r.throws);
            return { rows: r.rows ?? [] };
        }
        return { rows: [] };
    },
    pool: {
        connect: async () => ({
            query: async (text: string, values?: unknown[]) => {
                txQueries.push({ text: text.replace(/\s+/g, ' ').trim(), values });
                if (/MAX\(version_no\)/.test(text)) return { rows: [{ next: 3 }] };
                if (/INSERT INTO sop_versions/.test(text)) return { rows: [{ id: 'v3' }] };
                return { rows: [] };
            },
            release: () => undefined,
        }),
    },
}));

const auth = { context: { userId: '00000000-0000-4000-8000-00000000000a', companyId: 'c1', role: 'technician', departments: [] as string[] } as Record<string, unknown> | null };
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: async () => auth.context };
});

import { handler } from '../sops';
import { normalizeImport } from '../import-sop';
import { parseCreate, parseUpdate, summaryFromRow } from '../utils/sops';

const call = async (req: Record<string, unknown>) =>
    (handler as unknown as (e: unknown, c: unknown) => Promise<{ statusCode: number; body: string }>)(
        { headers: { authorization: 'Bearer x' }, queryStringParameters: null, body: null, httpMethod: 'GET', ...req },
        {},
    );
const parse = (r: { body: string }) => JSON.parse(r.body);

const readyContent = {
    version: 1,
    sections: [
        { type: 'section', id: 's1', kind: 'purpose', title: 'Purpose', blocks: [{ type: 'text', id: 'b1', text: 'Keep the room clean.' }] },
        { type: 'section', id: 's2', kind: 'procedure', title: 'Procedure', blocks: [{ type: 'step', id: 'b2', title: 'Clear benches', details: { estMinutes: 10 } }] },
    ],
};
const sopRow = (over: Record<string, unknown> = {}) => ({
    match: /FROM sops s LEFT JOIN sop_versions v ON v\.id = s\.current_version_id WHERE s\.id = \?::uuid/,
    rows: [{
        id: 'sop1', title: 'Trim room sanitation', department: 'trim', tags: [], status: 'draft', draft_content: readyContent,
        current_version_id: null, current_version_no: null, owner_user_id: 'u1', content_updated_at: '2026-12-01T00:00:00Z', published_at: null, updated_at: '2026-12-01T00:00:00Z',
        ...over,
    }],
});

beforeEach(() => {
    calls = [];
    responders = [];
    txQueries = [];
    auth.context = { userId: '00000000-0000-4000-8000-00000000000a', companyId: 'c1', role: 'technician', departments: [] };
});

describe('request parsing', () => {
    it('parseCreate requires a title, validates the department and normalises content', () => {
        expect(parseCreate({})).toMatchObject({ ok: false, status: 400 });
        expect(parseCreate({ title: 'x', department: 'marketing' })).toMatchObject({ ok: false });
        const ok = parseCreate({ title: '  Wash hands ', department: '', tags: ['a', 'a', ' b '], content: { sections: [] }, source: 'import' });
        expect(ok).toMatchObject({ ok: true, value: { title: 'Wash hands', department: null, tags: ['a', 'b'], source: 'import' } });
        expect(ok.ok && ok.value.content).toEqual({ version: 1, sections: [] });
    });

    it('parseUpdate only carries the fields that were sent', () => {
        expect(parseUpdate({})).toMatchObject({ ok: false });
        const r = parseUpdate({ id: 'sop1', title: 'New' });
        expect(r).toEqual({ ok: true, value: { id: 'sop1', title: 'New' } });
        const bad = parseUpdate({ id: 'sop1', content: 'nope' });
        expect(bad).toMatchObject({ ok: false, status: 400 });
    });

    it('summaryFromRow counts steps, sums minutes and flags unpublished edits', () => {
        const base = sopRow().rows[0];
        const s = summaryFromRow({ ...base, status: 'published', current_version_no: 2, published_at: '2026-11-01T00:00:00Z' } as never, { role: 'director', departments: [] });
        expect(s).toMatchObject({ stepCount: 1, sectionCount: 2, estMinutes: 10, currentVersionNo: 2, hasDraftChanges: true, canEdit: true });
        const t = summaryFromRow(base as never, { role: 'technician', departments: ['trim'] });
        expect(t.canEdit).toBe(false);
    });
});

describe('GET', () => {
    it('lists non-archived SOPs for the company, with canEdit per caller', async () => {
        auth.context = { ...auth.context!, role: 'department_manager', departments: ['trim'] };
        responders = [{ match: /FROM sops s LEFT JOIN sop_versions v ON v\.id = s\.current_version_id WHERE s\.company_id = \? AND s\.status <> 'archived'/, rows: [sopRow().rows[0], { ...sopRow().rows[0], id: 'sop2', department: 'extraction' }] }];
        const r = await call({ httpMethod: 'GET' });
        expect(r.statusCode).toBe(200);
        const { sops } = parse(r);
        expect(sops.map((s: { id: string; canEdit: boolean }) => [s.id, s.canEdit])).toEqual([['sop1', true], ['sop2', false]]);
        expect(calls[0].values).toContain('c1');
    });

    it('answers 503 while migration 077 is pending', async () => {
        responders = [{ match: /FROM sops/, throws: { code: '42P01' } }];
        const r = await call({ httpMethod: 'GET' });
        expect(r.statusCode).toBe(503);
    });

    it('404s a detail from another company (query is company-scoped)', async () => {
        const r = await call({ httpMethod: 'GET', queryStringParameters: { id: 'nope' } });
        expect(r.statusCode).toBe(404);
        expect(calls[0].values).toEqual(['nope', 'c1']);
    });
});

describe('POST create', () => {
    it('refuses technicians', async () => {
        const r = await call({ httpMethod: 'POST', body: JSON.stringify({ title: 'x', department: 'trim' }) });
        expect(r.statusCode).toBe(403);
        expect(calls).toHaveLength(0);
    });

    it('keeps a department manager inside their departments and out of company-wide', async () => {
        auth.context = { ...auth.context!, role: 'department_manager', departments: ['trim'] };
        expect((await call({ httpMethod: 'POST', body: JSON.stringify({ title: 'x', department: 'extraction' }) })).statusCode).toBe(403);
        const wide = await call({ httpMethod: 'POST', body: JSON.stringify({ title: 'x', department: null }) });
        expect(wide.statusCode).toBe(403);
        expect(parse(wide).error).toMatch(/directors/i);
    });

    it('creates and returns the detail', async () => {
        auth.context = { ...auth.context!, role: 'department_manager', departments: ['trim'] };
        responders = [{ match: /INSERT INTO sops/, rows: [{ id: 'sop1' }] }, sopRow()];
        const r = await call({ httpMethod: 'POST', body: JSON.stringify({ title: 'Trim room sanitation', department: 'trim', source: 'blank' }) });
        expect(r.statusCode).toBe(201);
        const insert = calls.find(c => /INSERT INTO sops/.test(c.text))!;
        expect(insert.values.slice(0, 3)).toEqual(['c1', 'Trim room sanitation', 'trim']);
        expect(parse(r).sop).toMatchObject({ id: 'sop1', title: 'Trim room sanitation', canEdit: true, versions: [], linkedTemplates: [] });
    });
});

describe('PATCH', () => {
    it('refuses edits outside the caller\'s departments', async () => {
        auth.context = { ...auth.context!, role: 'department_manager', departments: ['extraction'] };
        responders = [sopRow()];
        const r = await call({ httpMethod: 'PATCH', body: JSON.stringify({ id: 'sop1', title: 'x' }) });
        expect(r.statusCode).toBe(403);
    });

    it('bumps content_updated_at only when content changes and relinks run templates', async () => {
        auth.context = { ...auth.context!, role: 'director', departments: [] };
        responders = [sopRow()];
        await call({ httpMethod: 'PATCH', body: JSON.stringify({ id: 'sop1', title: 'Renamed', linkTemplateIds: ['t1', 't2'] }) });
        const update = calls.find(c => /UPDATE sops SET/.test(c.text))!;
        // [setTitle, title, setDept, dept, setTags, tags, setContent, content, setContent, userId, id, companyId]
        expect(update.values[0]).toBe(true);
        expect(update.values[1]).toBe('Renamed');
        expect(update.values[6]).toBe(false);
        expect(calls.some(c => /UPDATE process_templates SET sop_id = NULL/.test(c.text))).toBe(true);
        const link = calls.find(c => /UPDATE process_templates SET sop_id = \?::uuid WHERE id = ANY/.test(c.text))!;
        expect(link.values).toEqual(['sop1', ['t1', 't2'], 'c1']);
    });

    it('rejects edits to an archived SOP', async () => {
        auth.context = { ...auth.context!, role: 'director', departments: [] };
        responders = [sopRow({ status: 'archived' })];
        const r = await call({ httpMethod: 'PATCH', body: JSON.stringify({ id: 'sop1', title: 'x' }) });
        expect(r.statusCode).toBe(409);
    });
});

describe('POST ?action=publish', () => {
    it('refuses with the builder\'s problem list when the draft is not ready', async () => {
        auth.context = { ...auth.context!, role: 'director', departments: [] };
        responders = [sopRow({ draft_content: { version: 1, sections: [] } })];
        const r = await call({ httpMethod: 'POST', queryStringParameters: { action: 'publish' }, body: JSON.stringify({ id: 'sop1' }) });
        expect(r.statusCode).toBe(422);
        expect(parse(r).problems).toEqual(['Write a sentence under Purpose.', 'Add at least one step with a title.']);
        expect(txQueries).toHaveLength(0);
    });

    it('snapshots the draft as the next version inside a transaction', async () => {
        auth.context = { ...auth.context!, role: 'department_manager', departments: ['trim'] };
        responders = [sopRow()];
        const r = await call({ httpMethod: 'POST', queryStringParameters: { action: 'publish' }, body: JSON.stringify({ id: 'sop1', changeNote: 'First cut' }) });
        expect(r.statusCode).toBe(200);
        expect(txQueries.map(q => q.text.split(' ')[0])).toEqual(['BEGIN', 'SELECT', 'INSERT', 'UPDATE', 'COMMIT']);
        const insert = txQueries.find(q => /INSERT INTO sop_versions/.test(q.text))!;
        expect(insert.values?.slice(0, 3)).toEqual(['sop1', 3, 'Trim room sanitation']);
        expect(insert.values?.[4]).toBe('First cut');
        const update = txQueries.find(q => /UPDATE sops SET status = 'published'/.test(q.text))!;
        expect(update.values).toEqual(['v3', auth.context!.userId, 'sop1', 'c1']);
    });

    it('technicians cannot publish', async () => {
        responders = [sopRow()];
        const r = await call({ httpMethod: 'POST', queryStringParameters: { action: 'publish' }, body: JSON.stringify({ id: 'sop1' }) });
        expect(r.statusCode).toBe(403);
    });
});

describe('DELETE', () => {
    it('archives rather than deletes', async () => {
        auth.context = { ...auth.context!, role: 'director', departments: [] };
        responders = [sopRow()];
        const r = await call({ httpMethod: 'DELETE', queryStringParameters: { id: 'sop1' } });
        expect(r.statusCode).toBe(200);
        expect(calls.some(c => /UPDATE sops SET status = 'archived'/.test(c.text))).toBe(true);
        expect(calls.some(c => /DELETE FROM/.test(c.text))).toBe(false);
    });
});

describe('normalizeImport', () => {
    it('clamps confidence, validates content and drops junk notes', () => {
        const r = normalizeImport({
            title: 'Daily sanitation',
            department: 'trim',
            summary: 'Once a day.',
            confidence: '1.7',
            content: { sections: [{ kind: 'procedure', blocks: [{ type: 'step', title: 'Sweep' }] }] },
            notes: ['Added PPE', 42, '  '],
            unmapped: 'not a list',
        });
        expect(r.title).toBe('Daily sanitation');
        expect(r.department).toBe('trim');
        expect(r.confidence).toBe(1);
        expect(r.content.summary).toBe('Once a day.');
        expect(r.content.sections[0].blocks[0]).toMatchObject({ type: 'step', title: 'Sweep' });
        expect(r.notes).toEqual(['Added PPE']);
        expect(r.unmapped).toEqual([]);
    });

    it('falls back to an empty document and neutral confidence on garbage', () => {
        const r = normalizeImport('???');
        expect(r).toMatchObject({ title: 'Imported SOP', department: null, confidence: 0.5, notes: [], unmapped: [] });
        expect(r.content.sections).toEqual([]);
    });
});
