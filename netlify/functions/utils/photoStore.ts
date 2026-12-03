import { sql } from './db';

/**
 * Byte store for plant health photos. The only code that touches
 * plant_health_photo_blobs; swap the body of these functions to move bytes
 * to an object store without touching the handlers.
 *
 * Bytes travel as hex / base64 text so the result doesn't depend on how the
 * HTTP driver maps bytea.
 */

export const PHOTO_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Full image cap after client-side downscale (binary bytes). */
export const MAX_PHOTO_BYTES = 1_800_000;
/** Thumbnail cap (binary bytes). */
export const MAX_THUMB_BYTES = 200_000;
export const MAX_PHOTOS_PER_EVENT = 12;

export type PhotoVariant = 'full' | 'thumb';

export interface PhotoBlobInput {
    mediaType: string;
    data: Buffer;
    thumb: Buffer | null;
    width: number | null;
    height: number | null;
}

export interface PhotoBlobBytes {
    mediaType: string;
    data: Buffer;
}

export async function putPhotoBlob(companyId: string, input: PhotoBlobInput): Promise<string> {
    // decode() is strict, so a NULL thumb hex stores a NULL thumb.
    const thumbHex = input.thumb ? input.thumb.toString('hex') : null;
    const { rows } = await sql`
        INSERT INTO plant_health_photo_blobs (company_id, media_type, width, height, byte_size, data, thumb)
        VALUES (
            ${companyId}, ${input.mediaType}, ${input.width}, ${input.height}, ${input.data.length},
            decode(${input.data.toString('hex')}, 'hex'),
            decode(${thumbHex}::text, 'hex')
        )
        RETURNING id
    `;
    return rows[0].id as string;
}

/** Bytes for one attachment, scoped to the company that owns it. Thumbnail falls back to the full image. */
export async function getPhotoBytes(companyId: string, photoId: string, variant: PhotoVariant): Promise<PhotoBlobBytes | null> {
    const { rows } = await sql`
        SELECT b.media_type,
               encode(CASE WHEN ${variant === 'thumb'} AND b.thumb IS NOT NULL THEN b.thumb ELSE b.data END, 'base64') AS b64,
               (${variant === 'thumb'} AND b.thumb IS NOT NULL) AS is_thumb
        FROM plant_health_photos p
        JOIN plant_health_photo_blobs b ON b.id = p.blob_id
        WHERE p.id = ${photoId}::uuid AND p.company_id = ${companyId}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
        mediaType: row.is_thumb ? 'image/jpeg' : String(row.media_type),
        data: Buffer.from(String(row.b64), 'base64'),
    };
}

/** Delete an attachment; the blob goes with it once nothing else points at it. */
export async function deletePhoto(companyId: string, photoId: string): Promise<boolean> {
    const { rows } = await sql`
        DELETE FROM plant_health_photos
        WHERE id = ${photoId}::uuid AND company_id = ${companyId}
        RETURNING blob_id
    `;
    if (rows.length === 0) return false;
    await sql`
        DELETE FROM plant_health_photo_blobs b
        WHERE b.id = ${rows[0].blob_id}::uuid AND b.company_id = ${companyId}
          AND NOT EXISTS (SELECT 1 FROM plant_health_photos p WHERE p.blob_id = b.id)
    `;
    return true;
}
