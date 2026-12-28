import { Handler } from '@netlify/functions';
import { getAvatarBytes } from './utils/avatarStore';
import { verifyAvatarSignature } from './utils/photoUrls';

/**
 * Serves a user's profile picture.
 *
 *   GET ?id=<userId>&ver=<updated_at ms>&exp=<ms since epoch>&sig=<hmac>
 *
 * No Bearer token: the browser loads these through <img src>, so access is
 * proven by the signature the profile payload carried (see utils/photoUrls.ts).
 * Mirrors plant-health-photo.ts.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    const q = event.queryStringParameters ?? {};
    const id = q.id ?? '';
    const version = Number(q.ver);
    const exp = Number(q.exp);
    const sig = q.sig ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id) || !sig) return text(400, 'Bad request');
    if (!verifyAvatarSignature(id, version, exp, sig)) return text(403, 'Link expired or invalid');

    try {
        const avatar = await getAvatarBytes(id);
        if (!avatar) return text(404, 'Not found');
        return {
            statusCode: 200,
            headers: {
                'Content-Type': avatar.mediaType,
                'Content-Length': String(avatar.data.length),
                'Cache-Control': 'private, max-age=86400, immutable',
                'X-Content-Type-Options': 'nosniff',
            },
            body: avatar.data.toString('base64'),
            isBase64Encoded: true,
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error in user-avatar:', msg);
        return text(500, 'Failed to load picture');
    }
};

function text(statusCode: number, body: string) {
    return { statusCode, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, body };
}
