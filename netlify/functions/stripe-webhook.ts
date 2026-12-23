import type { Handler } from '@netlify/functions';
import { applyBillingEvent, creditEngine, jsonResponse as json } from './utils/billing';
import { getBillingProvider } from './utils/payments';
import { captureError } from './utils/sentry';

/**
 * POST — payment provider webhooks (Stripe today; the mock provider in tests
 * and local dev). No bearer auth: the provider signs the raw body and
 * `parseWebhook` verifies it (400 otherwise). Events are applied exactly once
 * through payment_webhook_events; a failure returns 500 so the provider
 * retries.
 *
 * Local Stripe testing:
 *   stripe listen --forward-to localhost:8888/.netlify/functions/stripe-webhook
 *   stripe trigger checkout.session.completed
 */
export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    const rawBody = event.body ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8') : Buffer.alloc(0);
    if (!rawBody.length) return json(400, { error: 'Empty body.' });

    const provider = getBillingProvider();
    const normalized = provider.parseWebhook(rawBody, event.headers as Record<string, string | undefined>);
    if (!normalized) return json(400, { error: 'Invalid webhook signature.' });

    try {
        const result = await applyBillingEvent(normalized, { grantCredits: creditEngine().grantCredits });
        if (!result.applied && result.reason !== 'duplicate' && result.reason !== 'ignored') {
            console.log(`[stripe-webhook] ${normalized.type} ${normalized.providerEventId} not applied: ${result.reason}`);
        }
        return json(200, { received: true, ...result });
    } catch (error) {
        console.error(`stripe-webhook error (${normalized.type} ${normalized.providerEventId}):`, error);
        captureError(error, { function: 'stripe-webhook', eventType: normalized.type, providerEventId: normalized.providerEventId });
        return json(500, { error: 'Webhook processing failed; it will be retried.' });
    }
};
