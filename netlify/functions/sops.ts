import { Handler } from '@netlify/functions';
import { pool, sql } from './utils/db';
import { resolveContext, type AuthenticatedContext } from './utils/auth';
import { canCreateSop, canEditSop } from '../../shared/sop/access';
import { emptySopContent, publishProblems } from '../../shared/sop/schema';
import { contentFromRow, detailFromRow, parseCreate, parsePublish, parseUpdate, summaryFromRow, type SopRow, type SopVersionRow } from './utils/sops';

/**
 * SOPs v2 (migration 077).
 *
 *   GET    ?includeArchived=1          → { sops: SopSummary[] }
 *   GET    ?id=…                       → { sop: SopDetail }  (draft content + versions)
 *   POST   CreateSopRequest            → { sop }             201
 *   POST   ?action=publish  { id, changeNote? } → { sop }    snapshots the draft into sop_versions
 *   PATCH  UpdateSopRequest            → { sop }             title / department / tags / content / linked run templates
 *   DELETE ?id=…                       → { sop }             archives (never deletes)
 *
 * Access (shared/sop/access.ts): directors and admins everywhere; department
 * managers in their own departments; everyone else reads. Every query is
 * scoped by company_id.
 */

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const isMissingSchema = (err: unknown) => {
    const code = (err as { code?: string } | null)?.code;
    return code === '42P01' || code === '42703';
};

async function loadRow(companyId: string, id: string): Promise<SopRow | null> {
    const { rows } = await sql`
        SELECT s.id, s.title, s.department, s.tags, s.status, s.draft_content, s.current_version_id,
               v.version_no AS current_version_no, s.owner_user_id, s.content_updated_at, s.published_at, s.updated_at
        FROM sops s LEFT JOIN sop_versions v ON v.id = s.current_version_id
        WHERE s.id = ${id}::uuid AND s.company_id = ${companyId}
    `;
    return (rows[0] as SopRow | undefined) ?? null;
}

async function loadDetail(ctx: AuthenticatedContext, id: string) {
    const row = await loadRow(ctx.companyId, id);
    if (!row) return null;
    const [{ rows: versions }, { rows: linked }] = await Promise.all([
        sql`SELECT id, version_no, change_note, created_by, created_at FROM sop_versions WHERE sop_id = ${id}::uuid ORDER BY version_no DESC LIMIT 50`,
        sql`SELECT id, name FROM process_templates WHERE sop_id = ${id}::uuid AND company_id = ${ctx.companyId} AND is_active = true ORDER BY name`,
    ]);
    return detailFromRow(row, versions as SopVersionRow[], (linked as Array<{ id: string; name: string }>).map(t => ({ id: String(t.id), name: t.name })), ctx);
}

export const handler: Handler = async (event) => {
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Unauthorized' });
        const q = event.queryStringParameters ?? {};

        if (event.httpMethod === 'GET') {
            if (q.id) {
                const sop = await loadDetail(ctx, q.id);
                return sop ? json(200, { sop }) : json(404, { error: 'SOP not found.' });
            }
            const includeArchived = q.includeArchived === '1' || q.includeArchived === 'true';
            const { rows } = includeArchived
                ? await sql`SELECT s.id, s.title, s.department, s.tags, s.status, s.draft_content, s.current_version_id, v.version_no AS current_version_no, s.owner_user_id, s.content_updated_at, s.published_at, s.updated_at
                            FROM sops s LEFT JOIN sop_versions v ON v.id = s.current_version_id
                            WHERE s.company_id = ${ctx.companyId} ORDER BY s.updated_at DESC`
                : await sql`SELECT s.id, s.title, s.department, s.tags, s.status, s.draft_content, s.current_version_id, v.version_no AS current_version_no, s.owner_user_id, s.content_updated_at, s.published_at, s.updated_at
                            FROM sops s LEFT JOIN sop_versions v ON v.id = s.current_version_id
                            WHERE s.company_id = ${ctx.companyId} AND s.status <> 'archived' ORDER BY s.updated_at DESC`;
            return json(200, { sops: (rows as SopRow[]).map(r => summaryFromRow(r, ctx)) });
        }

        let body: unknown = {};
        if (event.httpMethod === 'POST' || event.httpMethod === 'PATCH') {
            try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON body.' }); }
        }

        if (event.httpMethod === 'POST' && q.action === 'publish') {
            const parsed = parsePublish(body);
            if (!parsed.ok) return json(parsed.status, { error: parsed.error });
            const row = await loadRow(ctx.companyId, parsed.value.id);
            if (!row) return json(404, { error: 'SOP not found.' });
            if (!canEditSop(ctx.role, ctx.departments, row.department as never)) return json(403, { error: 'You can only publish SOPs in your own departments.' });
            if (row.status === 'archived') return json(409, { error: 'Restore this SOP before publishing it.' });
            const content = contentFromRow(row.draft_content);
            const problems = publishProblems(row.title, content);
            if (problems.length) return json(422, { error: problems[0], problems });

            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const { rows: [{ next }] } = await client.query('SELECT COALESCE(MAX(version_no), 0) + 1 AS next FROM sop_versions WHERE sop_id = $1', [row.id]);
                const { rows: [version] } = await client.query(
                    `INSERT INTO sop_versions (sop_id, version_no, title, content, change_note, created_by)
                     VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING id`,
                    [row.id, next, row.title, JSON.stringify(content), parsed.value.changeNote ?? null, ctx.userId],
                );
                await client.query(
                    `UPDATE sops SET status = 'published', current_version_id = $1, published_at = NOW(), updated_by = $2
                     WHERE id = $3 AND company_id = $4`,
                    [version.id, ctx.userId, row.id, ctx.companyId],
                );
                await client.query('COMMIT');
            } catch (e) {
                await client.query('ROLLBACK');
                throw e;
            } finally {
                client.release();
            }
            return json(200, { sop: await loadDetail(ctx, row.id) });
        }

        if (event.httpMethod === 'POST') {
            if (!canCreateSop(ctx.role, ctx.departments)) return json(403, { error: 'Only department managers and directors can create SOPs.' });
            const parsed = parseCreate(body);
            if (!parsed.ok) return json(parsed.status, { error: parsed.error });
            const { title, department, tags, content, source } = parsed.value;
            if (!canEditSop(ctx.role, ctx.departments, department)) {
                return json(403, { error: department ? 'You can only create SOPs in your own departments.' : 'Only directors can create company-wide SOPs. Pick a department.' });
            }
            const { rows: [created] } = await sql`
                INSERT INTO sops (company_id, title, department, tags, draft_content, source, owner_user_id, created_by, updated_by)
                VALUES (${ctx.companyId}, ${title}, ${department}, ${tags ?? []}, ${JSON.stringify(content ?? emptySopContent())}::jsonb, ${source ?? 'blank'}, ${ctx.userId}::uuid, ${ctx.userId}::uuid, ${ctx.userId}::uuid)
                RETURNING id
            `;
            return json(201, { sop: await loadDetail(ctx, String(created.id)) });
        }

        if (event.httpMethod === 'PATCH') {
            const parsed = parseUpdate(body);
            if (!parsed.ok) return json(parsed.status, { error: parsed.error });
            const patch = parsed.value;
            const row = await loadRow(ctx.companyId, patch.id);
            if (!row) return json(404, { error: 'SOP not found.' });
            if (!canEditSop(ctx.role, ctx.departments, row.department as never)) return json(403, { error: 'You can only edit SOPs in your own departments.' });
            if (patch.department !== undefined && !canEditSop(ctx.role, ctx.departments, patch.department)) {
                return json(403, { error: patch.department ? 'You can only move SOPs into your own departments.' : 'Only directors can make an SOP company-wide.' });
            }
            if (row.status === 'archived') return json(409, { error: 'This SOP is archived.' });

            const setTitle = patch.title !== undefined;
            const setDept = patch.department !== undefined;
            const setTags = patch.tags !== undefined;
            const setContent = patch.content !== undefined;
            if (setTitle || setDept || setTags || setContent) {
                await sql`
                    UPDATE sops SET
                        title = CASE WHEN ${setTitle} THEN ${patch.title ?? null} ELSE title END,
                        department = CASE WHEN ${setDept} THEN ${patch.department ?? null} ELSE department END,
                        tags = CASE WHEN ${setTags} THEN ${patch.tags ?? []}::text[] ELSE tags END,
                        draft_content = CASE WHEN ${setContent} THEN ${JSON.stringify(patch.content ?? null)}::jsonb ELSE draft_content END,
                        content_updated_at = CASE WHEN ${setContent} THEN NOW() ELSE content_updated_at END,
                        updated_by = ${ctx.userId}::uuid
                    WHERE id = ${row.id}::uuid AND company_id = ${ctx.companyId}
                `;
            }
            if (patch.linkTemplateIds !== undefined) {
                await sql`UPDATE process_templates SET sop_id = NULL WHERE sop_id = ${row.id}::uuid AND company_id = ${ctx.companyId}`;
                if (patch.linkTemplateIds.length) {
                    await sql`UPDATE process_templates SET sop_id = ${row.id}::uuid WHERE id = ANY(${patch.linkTemplateIds}::uuid[]) AND company_id = ${ctx.companyId}`;
                }
            }
            return json(200, { sop: await loadDetail(ctx, row.id) });
        }

        if (event.httpMethod === 'DELETE') {
            if (!q.id) return json(400, { error: 'id is required.' });
            const row = await loadRow(ctx.companyId, q.id);
            if (!row) return json(404, { error: 'SOP not found.' });
            if (!canEditSop(ctx.role, ctx.departments, row.department as never)) return json(403, { error: 'You can only archive SOPs in your own departments.' });
            await sql`UPDATE sops SET status = 'archived', archived_at = NOW(), updated_by = ${ctx.userId}::uuid WHERE id = ${row.id}::uuid AND company_id = ${ctx.companyId}`;
            return json(200, { sop: await loadDetail(ctx, row.id) });
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        if (isMissingSchema(error)) {
            console.warn('sops: tables missing (run migration 077):', error instanceof Error ? error.message : error);
            return json(503, { error: 'SOPs are not available yet on this server (migration 077 pending).' });
        }
        console.error('sops error:', error);
        return json(500, { error: 'Something went wrong saving the SOP.' });
    }
};
