import { sql } from './db';

/**
 * Byte store for profile pictures (migration 076). The only code that touches
 * user_avatars, mirroring photoStore.ts for plant health photos: swap these
 * bodies to move bytes to an object store without touching the handlers.
 *
 * One row per user. Bytes travel as hex / base64 text so the result doesn't
 * depend on how the HTTP driver maps bytea.
 */

export const AVATAR_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Client downsizes to ≤ 512 px / ~500 KB; this is the backstop (binary bytes). */
export const MAX_AVATAR_BYTES = 600_000;
export const MAX_AVATAR_EDGE = 512;

export interface AvatarInput {
    mediaType: string;
    data: Buffer;
    width: number | null;
    height: number | null;
}

export interface AvatarBytes {
    mediaType: string;
    data: Buffer;
}

/** Store (or replace) a user's picture; returns the new version stamp (updated_at in ms). */
export async function putAvatar(companyId: string, userId: string, input: AvatarInput): Promise<number> {
    const { rows } = await sql`
        INSERT INTO user_avatars (user_id, company_id, media_type, width, height, byte_size, data, updated_at)
        VALUES (
            ${userId}::uuid, ${companyId}, ${input.mediaType}, ${input.width}, ${input.height}, ${input.data.length},
            decode(${input.data.toString('hex')}, 'hex'), NOW()
        )
        ON CONFLICT (user_id) DO UPDATE SET
            company_id = EXCLUDED.company_id,
            media_type = EXCLUDED.media_type,
            width = EXCLUDED.width,
            height = EXCLUDED.height,
            byte_size = EXCLUDED.byte_size,
            data = EXCLUDED.data,
            updated_at = NOW()
        RETURNING (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS version
    `;
    return Number(rows[0].version);
}

export async function deleteAvatar(companyId: string, userId: string): Promise<boolean> {
    const { rows } = await sql`
        DELETE FROM user_avatars WHERE user_id = ${userId}::uuid AND company_id = ${companyId}
        RETURNING user_id
    `;
    return rows.length > 0;
}

/** Version stamp of a user's current picture, or null when they have none. */
export async function getAvatarVersion(companyId: string, userId: string): Promise<number | null> {
    const { rows } = await sql`
        SELECT (EXTRACT(EPOCH FROM updated_at) * 1000)::bigint AS version
        FROM user_avatars WHERE user_id = ${userId}::uuid AND company_id = ${companyId}
    `;
    return rows[0] ? Number(rows[0].version) : null;
}

/** Bytes of a user's picture. The company is looked up from the row, since the signed link carries no token. */
export async function getAvatarBytes(userId: string): Promise<AvatarBytes | null> {
    const { rows } = await sql`
        SELECT media_type, encode(data, 'base64') AS b64
        FROM user_avatars WHERE user_id = ${userId}::uuid
    `;
    const row = rows[0];
    if (!row) return null;
    return { mediaType: String(row.media_type), data: Buffer.from(String(row.b64), 'base64') };
}
