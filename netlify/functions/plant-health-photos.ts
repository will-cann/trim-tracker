import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext, authorize } from './utils/auth';
import { deletePhoto, putPhotoBlob, MAX_PHOTO_BYTES, MAX_THUMB_BYTES, MAX_PHOTOS_PER_EVENT, PHOTO_MEDIA_TYPES } from './utils/photoStore';
import { loadPhotosForEvents } from './utils/plantHealthPhotos';

/**
 * Photos attached to plant health events.
 *
 *   POST   { eventIds: string[], mediaType, data (base64), thumb? (base64 JPEG),
 *            width?, height?, caption?, takenAt? }
 *          Stores the bytes once and attaches them to every listed event (a
 *          capture logged on several plants at once). Images are downsized
 *          client-side; the caps here are a backstop.
 *   DELETE ?id=<photoId>
 *          Removes the attachment (and the bytes once nothing points at them).
 *
 * Bytes are read back through plant-health-photo via the signed URLs the
 * event payloads carry.
 */
export const handler: Handler = async (event) => {
    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) return json(401, { error: 'Unauthorized' });
        const denied = authorize(context, 'technician');
        if (denied) return denied;

        if (event.httpMethod === 'POST') {
            const body = JSON.parse(event.body || '{}');
            const eventIds: string[] = Array.isArray(body.eventIds)
                ? [...new Set(body.eventIds.filter((x: unknown) => typeof x === 'string' && x.length > 0))] as string[]
                : [];
            if (eventIds.length === 0) return json(400, { error: 'eventIds is required.' });

            const mediaType = typeof body.mediaType === 'string' ? body.mediaType.toLowerCase() : '';
            if (!PHOTO_MEDIA_TYPES.has(mediaType)) {
                return json(400, { error: `Unsupported image type. Use one of: ${[...PHOTO_MEDIA_TYPES].join(', ')}` });
            }
            const data = decodeBase64(body.data);
            if (!data || data.length === 0) return json(400, { error: 'data (base64 image bytes) is required.' });
            if (data.length > MAX_PHOTO_BYTES) {
                return json(413, { error: `Photo is too large (${Math.round(data.length / 1024)} KB). Limit is ${Math.round(MAX_PHOTO_BYTES / 1024)} KB after resizing.` });
            }
            const thumb = body.thumb != null ? decodeBase64(body.thumb) : null;
            if (thumb && thumb.length > MAX_THUMB_BYTES) return json(413, { error: 'Thumbnail is too large.' });

            const width = positiveInt(body.width);
            const height = positiveInt(body.height);
            const caption = typeof body.caption === 'string' && body.caption.trim() ? body.caption.trim().slice(0, 500) : null;
            const takenAt = typeof body.takenAt === 'string' && Number.isFinite(Date.parse(body.takenAt))
                ? new Date(body.takenAt).toISOString()
                : new Date().toISOString();

            const { rows: owned } = await sql`
                SELECT e.id, (SELECT COUNT(*) FROM plant_health_photos p WHERE p.event_id = e.id)::int AS photo_count
                FROM plant_health_events e
                WHERE e.company_id = ${context.companyId} AND e.id = ANY(${eventIds}::uuid[])
            `;
            if (owned.length !== eventIds.length) return json(404, { error: 'One or more events were not found.' });
            const full = owned.filter((r: any) => r.photo_count >= MAX_PHOTOS_PER_EVENT);
            if (full.length > 0) {
                return json(409, { error: `An event already has ${MAX_PHOTOS_PER_EVENT} photos. Remove one before adding more.` });
            }

            const blobId = await putPhotoBlob(context.companyId, { mediaType, data, thumb: thumb && thumb.length > 0 ? thumb : null, width, height });
            const { rows: created } = await sql`
                INSERT INTO plant_health_photos (company_id, event_id, blob_id, caption, taken_at, created_by)
                SELECT ${context.companyId}, e_id, ${blobId}::uuid, ${caption}, ${takenAt}::timestamptz,
                       (SELECT id FROM users WHERE id = ${context.userId}::uuid)
                FROM UNNEST(${eventIds}::uuid[]) AS e_id
                RETURNING id, event_id
            `;
            const byEvent = await loadPhotosForEvents(context.companyId, eventIds);
            const createdIds = new Set(created.map((r: any) => String(r.id)));
            const photos = [...byEvent.values()].flat().filter(p => createdIds.has(p.id));
            return json(201, { success: true, photos });
        }

        if (event.httpMethod === 'DELETE') {
            const id = event.queryStringParameters?.id;
            if (!id) return json(400, { error: 'id is required.' });
            const removed = await deletePhoto(context.companyId, id);
            if (!removed) return json(404, { error: 'Photo not found.' });
            return json(200, { success: true });
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error in plant-health-photos:', msg);
        return json(500, { error: 'Failed to save plant health photo', detail: msg });
    }
};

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
