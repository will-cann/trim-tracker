import type { Handler } from '@netlify/functions';
import { provisionTrialForNewCompany, resolveContext } from './utils/auth';
import { creditEngine, findCompanyUser, getBillingStatus, jsonResponse as json } from './utils/billing';
import { captureError } from './utils/sentry';

/** How long the client should wait before asking again while the row is being provisioned. */
export const PROVISIONING_RETRY_AFTER_MS = 2000;

/**
 * GET — the signed-in company's `BillingStatus` (plan, trial, credits, seats,
 * enforcement flags). Any role: the trial bar and low-credit pill need it for
 * everyone; `canManage` tells the UI whether to show billing actions.
 *
 * A company with no billing row is a sign-up whose provisioning has not
 * landed yet (the browser's first requests race `auth.ts`), so the read
 * provisions the trial row itself. If that fails too the answer is a 503 with
 * `provisioning: true`, which the client retries briefly, rather than a
 * status that would render as an enterprise plan.
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'GET') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        const engine = creditEngine();
        const status = await getBillingStatus(ctx.companyId, ctx, {
            getCreditBalance: c => engine.getCreditBalance(c),
            grantCredits: engine.grantCredits,
            provisionAccount: async () => {
                const user = await findCompanyUser(ctx.companyId, ctx.userId);
                console.log(`[billing] no billing row for company=${ctx.companyId} on status read; provisioning the trial now`);
                return provisionTrialForNewCompany(ctx.companyId, user?.email ?? null, { grantCredits: engine.grantCredits });
            },
        });
        if (!status) {
            return {
                statusCode: 503,
                headers: { 'Content-Type': 'application/json', 'Retry-After': String(Math.ceil(PROVISIONING_RETRY_AFTER_MS / 1000)) },
                body: JSON.stringify({ error: 'Billing for this workspace is still being set up. Try again in a moment.', provisioning: true, retryAfterMs: PROVISIONING_RETRY_AFTER_MS }),
            };
        }
        return json(200, status);
    } catch (error) {
        console.error('billing-status error:', error);
        captureError(error, { function: 'billing-status' });
        return json(500, { error: 'Internal server error' });
    }
};
