import { Handler } from '@netlify/functions';
import { getPhotoBytes, type PhotoVariant } from './utils/photoStore';
import { verifyPhotoSignature } from './utils/photoUrls';
import { sql } from './utils/db';

/**
 * Serves the bytes of one plant health photo.
 *
 *   GET ?id=<photoId>&v=full|thumb&exp=<ms since epoch>&sig=<hmac>
 *
 * No Bearer token: the browser loads these through <img src>, so access is
 * proven by the signature the event payload carried (see utils/photoUrls.ts).
 * The photo's own company is looked up from the id, so a valid link for one
 * company can't be bent to another's photo.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    const q = event.queryStringParameters ?? {};
    const id = q.id ?? '';
    const variant: PhotoVariant = q.v === 'thumb' ? 'thumb' : 'full';
    const exp = Number(q.exp);
    const sig = q.sig ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id) || !sig) return text(400, 'Bad request');
    if (!verifyPhotoSignature(id, variant, exp, sig)) return text(403, 'Link expired or invalid');

    try {
        const { rows } = await sql`SELECT company_id FROM plant_health_photos WHERE id = ${id}::uuid`;
        const companyId = rows[0]?.company_id ? String(rows[0].company_id) : null;
        if (!companyId) return text(404, 'Not found');
        const photo = await getPhotoBytes(companyId, id, variant);
        if (!photo) return text(404, 'Not found');
        return {
            statusCode: 200,
            headers: {
                'Content-Type': photo.mediaType,
                'Content-Length': String(photo.data.length),
                'Cache-Control': 'private, max-age=86400, immutable',
                'X-Content-Type-Options': 'nosniff',
            },
            body: photo.data.toString('base64'),
            isBase64Encoded: true,
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error in plant-health-photo:', msg);
        return text(500, 'Failed to load photo');
    }
};

function text(statusCode: number, body: string) {
    return { statusCode, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, body };
}
