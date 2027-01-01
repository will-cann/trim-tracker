import { Handler } from '@netlify/functions';
import { getRunPhotoBytes, type RunPhotoVariant } from './utils/runPhotoStore';
import { verifyRunPhotoSignature } from './utils/photoUrls';

/**
 * Serves the bytes of one extraction run photo.
 *
 *   GET ?id=<photoId>&v=full|thumb&exp=<ms since epoch>&sig=<hmac>
 *
 * No Bearer token: the browser loads these through <img src>, so access is
 * proven by the signature the run payload carried (see utils/photoUrls.ts),
 * which only the server can mint for photos it has already scoped to the
 * caller's company. Mirrors plant-health-photo.ts.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    const q = event.queryStringParameters ?? {};
    const id = q.id ?? '';
    const variant: RunPhotoVariant = q.v === 'thumb' ? 'thumb' : 'full';
    const exp = Number(q.exp);
    const sig = q.sig ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id) || !sig) return text(400, 'Bad request');
    if (!verifyRunPhotoSignature(id, variant, exp, sig)) return text(403, 'Link expired or invalid');

    try {
        const photo = await getRunPhotoBytes(id, variant);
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
        console.error('Error in extraction-run-photo:', msg);
        return text(500, 'Failed to load photo');
    }
};

function text(statusCode: number, body: string) {
    return { statusCode, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, body };
}
