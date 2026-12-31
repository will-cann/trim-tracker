import { sql } from './db';
import { runPhotoUrl } from './photoUrls';
import type { RunPhoto } from '../../../shared/extraction/runPhotos';

/**
 * Byte store and metadata reads for extraction run photos. The only code
 * that touches extraction_run_photos' byte columns. Bytes sit inline in
 * Postgres (storage = 'db'); the table reserves `storage` / `object_key` so
 * putRunPhoto / getRunPhotoBytes can move rows to an object store later
 * without touching the handlers.
 *
 * Bytes travel as hex / base64 text so the result doesn't depend on how the
 * HTTP driver maps bytea. Mirrors photoStore.ts (plant health photos).
 */

export const RUN_PHOTO_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Full image cap after client-side downscale (binary bytes). */
export const MAX_RUN_PHOTO_BYTES = 1_800_000;
/** Thumbnail cap (binary bytes). */
export const MAX_RUN_THUMB_BYTES = 200_000;

export type RunPhotoVariant = 'full' | 'thumb';

export interface RunPhotoInput {
    runId: string;
    runStepId: string | null;
    mediaType: string;
    data: Buffer;
    thumb: Buffer | null;
    width: number | null;
    height: number | null;
    caption: string | null;
    takenAt: string;
    createdBy: string | null;
}

export interface RunPhotoBytes {
    mediaType: string;
    data: Buffer;
}

export interface RunPhotoRow {
    id: string;
    run_id: string;
    run_step_id: string | null;
    width?: number | null;
    height?: number | null;
    caption?: string | null;
    taken_at: Date | string;
}

export function serializeRunPhoto(row: RunPhotoRow, now = Date.now()): RunPhoto {
    const id = String(row.id);
    return {
        id,
        runId: String(row.run_id),
        runStepId: row.run_step_id ? String(row.run_step_id) : null,
        url: runPhotoUrl(id, 'full', now),
        thumbUrl: runPhotoUrl(id, 'thumb', now),
        width: row.width ?? null,
        height: row.height ?? null,
        caption: row.caption ?? null,
        takenAt: row.taken_at instanceof Date ? row.taken_at.toISOString() : new Date(row.taken_at).toISOString(),
    };
}

/** Stores one photo and returns it serialized with signed URLs. */
export async function putRunPhoto(companyId: string, input: RunPhotoInput): Promise<RunPhoto> {
    // decode() is strict, so a NULL thumb hex stores a NULL thumb.
    const thumbHex = input.thumb ? input.thumb.toString('hex') : null;
    const { rows } = await sql`
        INSERT INTO extraction_run_photos
            (company_id, run_id, run_step_id, media_type, width, height, byte_size, storage, data, thumb, caption, taken_at, created_by)
        VALUES (
            ${companyId}, ${input.runId}::uuid, ${input.runStepId}::uuid, ${input.mediaType}, ${input.width}, ${input.height}, ${input.data.length},
            'db',
            decode(${input.data.toString('hex')}, 'hex'),
            decode(${thumbHex}::text, 'hex'),
            ${input.caption}, ${input.takenAt}::timestamptz,
            (SELECT id FROM users WHERE id = ${input.createdBy}::uuid)
        )
        RETURNING id, run_id, run_step_id, width, height, caption, taken_at
    `;
    return serializeRunPhoto(rows[0] as unknown as RunPhotoRow);
}

/**
 * Bytes for one photo. Access is proven by the signed URL the caller
 * verified, so this resolves by id alone; the thumbnail falls back to the
 * full image.
 */
export async function getRunPhotoBytes(photoId: string, variant: RunPhotoVariant): Promise<RunPhotoBytes | null> {
    const { rows } = await sql`
        SELECT p.media_type,
               encode(CASE WHEN ${variant === 'thumb'} AND p.thumb IS NOT NULL THEN p.thumb ELSE p.data END, 'base64') AS b64,
               (${variant === 'thumb'} AND p.thumb IS NOT NULL) AS is_thumb
        FROM extraction_run_photos p
        WHERE p.id = ${photoId}::uuid AND p.storage = 'db'
    `;
    const row = rows[0];
    if (!row || row.b64 == null) return null;
    return {
        mediaType: row.is_thumb ? 'image/jpeg' : String(row.media_type),
        data: Buffer.from(String(row.b64), 'base64'),
    };
}

/** Deletes a photo the company owns. */
export async function deleteRunPhoto(companyId: string, photoId: string): Promise<boolean> {
    const { rows } = await sql`
        DELETE FROM extraction_run_photos
        WHERE id = ${photoId}::uuid AND company_id = ${companyId}
        RETURNING id
    `;
    return rows.length > 0;
}

/** Photos for a set of runs (metadata + signed URLs), grouped by run id, oldest first. */
export async function loadPhotosForRuns(companyId: string, runIds: readonly string[]): Promise<Map<string, RunPhoto[]>> {
    const byRun = new Map<string, RunPhoto[]>();
    if (runIds.length === 0) return byRun;
    const { rows } = await sql`
        SELECT id, run_id, run_step_id, width, height, caption, taken_at
        FROM extraction_run_photos
        WHERE company_id = ${companyId} AND run_id = ANY(${[...runIds]}::uuid[])
        ORDER BY taken_at ASC, created_at ASC
    `;
    const now = Date.now();
    for (const row of rows) {
        const dto = serializeRunPhoto(row as unknown as RunPhotoRow, now);
        const list = byRun.get(dto.runId) ?? [];
        list.push(dto);
        byRun.set(dto.runId, list);
    }
    return byRun;
}

/** Splits a run's photos into per-step lists and the run-level remainder. */
export function groupRunPhotos(photos: readonly RunPhoto[]): { byStep: Map<string, RunPhoto[]>; runLevel: RunPhoto[] } {
    const byStep = new Map<string, RunPhoto[]>();
    const runLevel: RunPhoto[] = [];
    for (const p of photos) {
        if (!p.runStepId) { runLevel.push(p); continue; }
        const list = byStep.get(p.runStepId) ?? [];
        list.push(p);
        byStep.set(p.runStepId, list);
    }
    return { byStep, runLevel };
}
