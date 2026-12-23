import { sql } from './db';
import { photoUrl } from './photoUrls';

/** Wire shape of a photo attached to a health event (mirrors PlantHealthPhoto in src/types/plantMap.ts). */
export interface PlantHealthPhotoDto {
    id: string;
    eventId: string;
    url: string;
    thumbUrl: string;
    width: number | null;
    height: number | null;
    caption: string | null;
    takenAt: string;
}

export function serializePhoto(row: any, now = Date.now()): PlantHealthPhotoDto {
    const id = String(row.id);
    return {
        id,
        eventId: String(row.event_id),
        url: photoUrl(id, 'full', now),
        thumbUrl: photoUrl(id, 'thumb', now),
        width: row.width ?? null,
        height: row.height ?? null,
        caption: row.caption ?? null,
        takenAt: row.taken_at instanceof Date ? row.taken_at.toISOString() : new Date(row.taken_at).toISOString(),
    };
}

/** Photos for a set of events, grouped by event id, oldest first. */
export async function loadPhotosForEvents(companyId: string, eventIds: readonly string[]): Promise<Map<string, PlantHealthPhotoDto[]>> {
    const byEvent = new Map<string, PlantHealthPhotoDto[]>();
    if (eventIds.length === 0) return byEvent;
    const { rows } = await sql`
        SELECT p.id, p.event_id, p.caption, p.taken_at, b.width, b.height
        FROM plant_health_photos p
        JOIN plant_health_photo_blobs b ON b.id = p.blob_id
        WHERE p.company_id = ${companyId} AND p.event_id = ANY(${[...eventIds]}::uuid[])
        ORDER BY p.taken_at ASC, p.created_at ASC
    `;
    const now = Date.now();
    for (const row of rows) {
        const dto = serializePhoto(row, now);
        const list = byEvent.get(dto.eventId) ?? [];
        list.push(dto);
        byEvent.set(dto.eventId, list);
    }
    return byEvent;
}

/** Adds `photos` to already-serialized events. */
export async function attachPhotos<T extends { id: string }>(companyId: string, events: T[]): Promise<Array<T & { photos: PlantHealthPhotoDto[] }>> {
    const byEvent = await loadPhotosForEvents(companyId, events.map(e => e.id));
    return events.map(e => ({ ...e, photos: byEvent.get(e.id) ?? [] }));
}
