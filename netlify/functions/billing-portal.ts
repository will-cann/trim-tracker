import type { Handler } from '@netlify/functions';
import { authorize, resolveContext } from './utils/auth';
import { appBaseUrl, jsonResponse as json } from './utils/billing';
import { findBillingAccount } from './utils/billingStore';
import { getBillingProvider } from './utils/payments';
import { captureError } from './utils/sentry';
import type { PortalResponse } from '../../shared/billing/types';

/**
 * POST → `PortalResponse` (director or admin): a provider-hosted billing
 * portal session (update card, download invoices, cancel). 409 when the
 * company has no provider customer yet (nothing to manage — check out first).
 */

const MANAGE_ROLE = 'director';

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        if (authorize(ctx, MANAGE_ROLE)) return json(403, { error: `Managing billing needs the ${MANAGE_ROLE} or admin role; you are ${ctx.role}.`, code: 'ROLE' });

        const account = await findBillingAccount(ctx.companyId);
        if (!account || !account.provider_customer_id) {
            return json(409, { error: 'There is no billing profile to manage yet. Activate the workspace first.', code: 'NO_CUSTOMER' });
        }
        if (account.payment_provider !== 'stripe' && account.payment_provider !== 'mock') {
            return json(409, { error: 'This workspace is billed manually; contact NeuroCann to change payment details.', code: 'NO_PORTAL' });
        }
        const provider = getBillingProvider(account.payment_provider);
        const { portalUrl } = await provider.createBillingPortalSession({
            providerCustomerId: account.provider_customer_id,
            returnUrl: `${appBaseUrl()}/settings?section=billing`,
        });
        const response: PortalResponse = { portalUrl };
        return json(200, response);
    } catch (error) {
        console.error('billing-portal error:', error);
        captureError(error, { function: 'billing-portal' });
        return json(500, { error: 'Could not open the billing portal.' });
    }
};
