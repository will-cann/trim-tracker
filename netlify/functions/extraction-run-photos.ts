import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, authorize } from './utils/auth';
import {
    deleteRunPhoto, loadPhotosForRuns, putRunPhoto,
    MAX_RUN_PHOTO_BYTES, MAX_RUN_THUMB_BYTES, RUN_PHOTO_MEDIA_TYPES,
} from './utils/runPhotoStore';
import { MAX_PHOTOS_PER_STEP, MAX_RUN_LEVEL_PHOTOS } from '../../shared/extraction/runPhotos';

/**
 * Photos attached to extraction runs and their steps.
 *
 *   POST   { runId, runStepId?, mediaType, data (base64), thumb? (base64 JPEG),
 *            width?, height?, caption?, takenAt? }
 *          Stores one capture against a step of the run (or the run itself
 *          when runStepId is omitted). Images are downsized client-side
 *          (src/lib/imagePrep.ts); the caps here are a backstop.
 *          → 201 { success, photo }
 *   GET    ?runId=<id>   → 200 { photos }  (all photos on the run, oldest first)
 *   DELETE ?id=<photoId> → 200 { success }
 *
 * Every query is scoped to the caller's company. Bytes are read back through
 * extraction-run-photo via the signed URLs each photo carries.
 */
export const handler: Handler = async (event) => {
    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) return json(401, { error: 'Unauthorized' });
        const denied = authorize(context, 'technician');
        if (denied) return denied;

        if (event.httpMethod === 'POST') {
            const body = JSON.parse(event.body || '{}');
            const runId = typeof body.runId === 'string' ? body.runId : '';
            if (!isUuid(runId)) return json(400, { error: 'runId is required.' });
            const runStepId = body.runStepId == null || body.runStepId === '' ? null : String(body.runStepId);
            if (runStepId !== null && !isUuid(runStepId)) return json(400, { error: 'runStepId must be a step id.' });

            const mediaType = typeof body.mediaType === 'string' ? body.mediaType.toLowerCase() : '';
            if (!RUN_PHOTO_MEDIA_TYPES.has(mediaType)) {
                return json(400, { error: `Unsupported image type. Use one of: ${[...RUN_PHOTO_MEDIA_TYPES].join(', ')}` });
            }
            const data = decodeBase64(body.data);
            if (!data || data.length === 0) return json(400, { error: 'data (base64 image bytes) is required.' });
            if (data.length > MAX_RUN_PHOTO_BYTES) {
                return json(413, { error: `Photo is too large (${Math.round(data.length / 1024)} KB). Limit is ${Math.round(MAX_RUN_PHOTO_BYTES / 1024)} KB after resizing.` });
            }
            const thumb = body.thumb != null ? decodeBase64(body.thumb) : null;
            if (thumb && thumb.length > MAX_RUN_THUMB_BYTES) return json(413, { error: 'Thumbnail is too large.' });

            const width = positiveInt(body.width);
            const height = positiveInt(body.height);
            const caption = typeof body.caption === 'string' && body.caption.trim() ? body.caption.trim().slice(0, 500) : null;
            const takenAt = typeof body.takenAt === 'string' && Number.isFinite(Date.parse(body.takenAt))
                ? new Date(body.takenAt).toISOString()
                : new Date().toISOString();

            const { rows: runRows } = await sql`
                SELECT r.status,
                       (SELECT COUNT(*) FROM extraction_run_photos p WHERE p.run_id = r.id AND p.run_step_id IS NULL)::int AS run_level_count
                FROM extraction_runs r
                WHERE r.id = ${runId}::uuid AND r.company_id = ${context.companyId}
            `;
            if (runRows.length === 0) return json(404, { error: 'Run not found.' });
            if (runRows[0].status === 'cancelled') return json(409, { error: 'This run was cancelled; photos can no longer be added.' });

            if (runStepId) {
                const { rows: stepRows } = await sql`
                    SELECT s.id,
                           (SELECT COUNT(*) FROM extraction_run_photos p WHERE p.run_step_id = s.id)::int AS photo_count
                    FROM extraction_run_steps s
                    WHERE s.id = ${runStepId}::uuid AND s.run_id = ${runId}::uuid
                `;
                if (stepRows.length === 0) return json(404, { error: 'Step not found on this run.' });
                if (Number(stepRows[0].photo_count) >= MAX_PHOTOS_PER_STEP) {
                    return json(409, { error: `This step already has ${MAX_PHOTOS_PER_STEP} photos. Remove one before adding more.` });
                }
            } else if (Number(runRows[0].run_level_count) >= MAX_RUN_LEVEL_PHOTOS) {
                return json(409, { error: `This run already has ${MAX_RUN_LEVEL_PHOTOS} run-level photos. Remove one before adding more.` });
            }

            const photo = await putRunPhoto(context.companyId, {
                runId, runStepId, mediaType, data,
                thumb: thumb && thumb.length > 0 ? thumb : null,
                width, height, caption, takenAt,
                createdBy: context.userId ?? null,
            });
            return json(201, { success: true, photo });
        }

        if (event.httpMethod === 'GET') {
            const runId = event.queryStringParameters?.runId ?? '';
            if (!isUuid(runId)) return json(400, { error: 'runId is required.' });
            const { rows } = await sql`SELECT id FROM extraction_runs WHERE id = ${runId}::uuid AND company_id = ${context.companyId}`;
            if (rows.length === 0) return json(404, { error: 'Run not found.' });
            const byRun = await loadPhotosForRuns(context.companyId, [runId]);
            return json(200, { photos: byRun.get(runId) ?? [] });
        }

        if (event.httpMethod === 'DELETE') {
            const id = event.queryStringParameters?.id ?? '';
            if (!isUuid(id)) return json(400, { error: 'id is required.' });
            const removed = await deleteRunPhoto(context.companyId, id);
            if (!removed) return json(404, { error: 'Photo not found.' });
            return json(200, { success: true });
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error in extraction-run-photos:', msg);
        return json(500, { error: 'Failed to save run photo', detail: msg });
    }
};

function isUuid(v: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function decodeBase64(value: unknown): Buffer | null {
    if (typeof value !== 'string') return null;
    const raw = value.includes(',') && value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value;
    if (!/^[A-Za-z0-9+/=\s]*$/.test(raw)) return null;
    return Buffer.from(raw, 'base64');
}

function positiveInt(v: unknown): number | null {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isInteger(n) && n > 0 && n < 20_000 ? n : null;
}

function json(statusCode: number, body: unknown) {
    return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
