import { Handler } from '@netlify/functions';
import { getBugScreenshotBytes } from './utils/bugReports';
import { verifyBugScreenshotSignature } from './utils/photoUrls';

/**
 * Serves a bug report's screenshot.
 *
 *   GET ?id=<reportId>&exp=<ms since epoch>&sig=<hmac>
 *
 * No Bearer token: Settings → Bug reports loads these through <img src>, so
 * access is proven by the signature the report payload carried (see
 * utils/photoUrls.ts). Mirrors user-avatar.ts.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    const q = event.queryStringParameters ?? {};
    const id = q.id ?? '';
    const exp = Number(q.exp);
    const sig = q.sig ?? '';
    if (!/^[0-9a-f-]{36}$/i.test(id) || !sig) return text(400, 'Bad request');
    if (!verifyBugScreenshotSignature(id, exp, sig)) return text(403, 'Link expired or invalid');

    try {
        const shot = await getBugScreenshotBytes(id);
        if (!shot) return text(404, 'Not found');
        return {
            statusCode: 200,
            headers: {
                'Content-Type': shot.mediaType,
                'Content-Length': String(shot.data.length),
                'Cache-Control': 'private, max-age=86400, immutable',
                'X-Content-Type-Options': 'nosniff',
            },
            body: shot.data.toString('base64'),
            isBase64Encoded: true,
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error in bug-report-screenshot:', msg);
        return text(500, 'Failed to load screenshot');
    }
};

function text(statusCode: number, body: string) {
    return { statusCode, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }, body };
}
