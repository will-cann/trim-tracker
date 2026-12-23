import { Handler } from '@netlify/functions';
import { resolveContext } from './utils/auth';
import { captureError } from './utils/sentry';
import { checkRateLimit } from './utils/rateLimit';
import { AiCreditsError, billingErrorResponse, withAiCredits } from './utils/aiCredits';
import { DEFAULT_TEMP_KEY_TTL_SECONDS, mintTemporaryDeepgramKey } from './utils/deepgramKeys';
import { microcreditsForSttSeconds } from '../../shared/billing/plans';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const authContext = await resolveContext(event.headers.authorization);
        if (!authContext) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        // Rate limit: 10 token requests per company per 60 seconds
        const rateLimit = await checkRateLimit(authContext.companyId, 'deepgram-token', 10, 60);
        if (!rateLimit.allowed) {
            return {
                statusCode: 429,
                headers: { 'Content-Type': 'application/json', 'Retry-After': String(rateLimit.retryAfterSeconds || 60) } as Record<string, string>,
                body: JSON.stringify({ error: 'Rate limit exceeded' }),
            };
        }

        const apiKey = process.env.DEEPGRAM_API_KEY;
        if (!apiKey) {
            console.error('DEEPGRAM_API_KEY not set');
            return {
                statusCode: 500,
                body: JSON.stringify({ error: 'Speech service not configured' }),
            };
        }

        // Each token is good for one ~10 minute session, so the session is
        // metered as that estimate up front. Exact per-minute metering needs
        // Deepgram usage callbacks (Phase 4 follow-up).
        const ttlSeconds = DEFAULT_TEMP_KEY_TTL_SECONDS;
        let minted;
        try {
            minted = await withAiCredits({ companyId: authContext.companyId, userId: authContext.userId, workflow: 'voice_stt' }, async (meter) => {
                const result = await mintTemporaryDeepgramKey({
                    apiKey,
                    projectId: process.env.DEEPGRAM_PROJECT_ID,
                    comment: `neurocann stt company=${authContext.companyId} user=${authContext.userId}`,
                    ttlSeconds,
                });
                meter.addMicrocredits(microcreditsForSttSeconds(ttlSeconds));
                return result;
            });
        } catch (err) {
            if (err instanceof AiCreditsError) return billingErrorResponse(err);
            throw err;
        }

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(minted.expiresAt ? { key: minted.key, expiresAt: minted.expiresAt } : { key: minted.key }),
        };
    } catch (error) {
        console.error('Error in deepgram-token:', error);
        captureError(error, { function: 'deepgram-token' });
        return {
            statusCode: 500,
            body: JSON.stringify({ error: 'Failed to generate token' }),
        };
    }
};
