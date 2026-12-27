import type { Handler } from '@netlify/functions';
import { resolveContext } from './utils/auth';
import { creditEngine, getBillingStatus, jsonResponse as json } from './utils/billing';
import { captureError } from './utils/sentry';

/**
 * GET — the signed-in company's `BillingStatus` (plan, trial, credits, seats,
 * enforcement flags). Any role: the trial bar and low-credit pill need it for
 * everyone; `canManage` tells the UI whether to show billing actions.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        const engine = creditEngine();
        const status = await getBillingStatus(ctx.companyId, ctx, { getCreditBalance: c => engine.getCreditBalance(c), grantCredits: engine.grantCredits });
        return json(200, status);
    } catch (error) {
        console.error('billing-status error:', error);
        captureError(error, { function: 'billing-status' });
        return json(500, { error: 'Internal server error' });
    }
};
