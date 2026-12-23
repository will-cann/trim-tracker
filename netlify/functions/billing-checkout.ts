import type { Handler } from '@netlify/functions';
import { authorize, resolveContext } from './utils/auth';
import { appBaseUrl, creditEngine, ensureBillingAccount, findCompanyUser, jsonResponse as json } from './utils/billing';
import { updateBillingAccount } from './utils/billingStore';
import { configuredProviderId, getBillingProvider, providerConfigured } from './utils/payments';
import { captureError } from './utils/sentry';
import { CREDIT_PACKS, METRC_SEAT, PLANS } from '../../shared/billing/plans';
import type { CheckoutRequest, CheckoutResponse } from '../../shared/billing/types';

/**
 * POST `CheckoutRequest` → `CheckoutResponse` (director or admin).
 *
 *   { kind: 'subscription', planCode, metrcSeats? }  hosted checkout for the
 *       workspace plan plus the initial Metrc writer seats;
 *   { kind: 'credit_pack', packCode }                 one-time credit pack.
 *
 * The provider's customer id is stored on the billing row immediately so
 * webhooks that arrive out of order still resolve the company. Success and
 * cancel URLs stay on this deploy: `${base}/?billing=success|cancel` unless
 * the request passes a same-origin path.
 */

const MANAGE_ROLE = 'director';

const parseBody = <T>(raw: string | null | undefined): T | null => {
    try {
        return JSON.parse(raw || '{}') as T;
    } catch {
        return null;
    }
};

/** Only same-origin paths: must start with a single '/', no scheme or host. */
const safePath = (v: unknown, fallback: string): string | null => {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== 'string' || !v.startsWith('/') || v.startsWith('//') || /[\s\\]/.test(v) || v.length > 512) return null;
    return v;
};

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        if (authorize(ctx, MANAGE_ROLE)) return json(403, { error: `Starting a checkout needs the ${MANAGE_ROLE} or admin role; you are ${ctx.role}.`, code: 'ROLE' });

        if (!providerConfigured()) {
            return json(503, { error: 'Payments are not configured on this server yet (no STRIPE_SECRET_KEY / BILLING_PROVIDER). Ask NeuroCann.', code: 'PROVIDER_NOT_CONFIGURED' });
        }
        const body = parseBody<Partial<CheckoutRequest>>(event.body);
        if (!body) return json(400, { error: 'Invalid JSON body.' });
        if (body.kind !== 'subscription' && body.kind !== 'credit_pack') return json(400, { error: "kind must be 'subscription' or 'credit_pack'.", code: 'KIND' });

        const base = appBaseUrl();
        const successPath = safePath(body.successPath, '/?billing=success');
        const cancelPath = safePath(body.cancelPath, '/?billing=cancel');
        if (!successPath || !cancelPath) return json(400, { error: 'successPath and cancelPath must be same-origin paths starting with "/".', code: 'PATH' });
        const successUrl = `${base}${successPath}`;
        const cancelUrl = `${base}${cancelPath}`;

        const account = await ensureBillingAccount(ctx.companyId, { startTrial: false }, { grantCredits: creditEngine().grantCredits });
        if (account.billing_mode !== 'self_serve') {
            return json(409, { error: `This workspace is billed ${account.billing_mode === 'grandfathered' ? 'under an existing agreement' : 'manually'}; there is nothing to check out. Contact NeuroCann to change that.`, code: 'NOT_SELF_SERVE' });
        }
        const providerId = account.provider_customer_id ? account.payment_provider : configuredProviderId();
        const provider = getBillingProvider(providerId);
        const user = await findCompanyUser(ctx.companyId, ctx.userId);
        const customerEmail = account.billing_email ?? user?.email ?? null;

        if (body.kind === 'subscription') {
            const planCode = body.planCode;
            if (planCode !== 'workspace_monthly' && planCode !== 'workspace_annual') {
                return json(400, { error: `planCode must be one of ${Object.keys(PLANS).join(', ')}.`, code: 'PLAN' });
            }
            const metrcSeats = body.metrcSeats === undefined ? 0 : body.metrcSeats;
            if (!Number.isInteger(metrcSeats) || (metrcSeats as number) < 0 || (metrcSeats as number) > METRC_SEAT.maxQuantity) {
                return json(400, { error: `metrcSeats must be a whole number from 0 to ${METRC_SEAT.maxQuantity}.`, code: 'SEATS' });
            }
            if (account.subscription_status === 'active' && account.provider_subscription_id) {
                return json(409, { error: 'This workspace already has an active subscription. Use Manage billing to change it.', code: 'ALREADY_SUBSCRIBED' });
            }
            const { checkoutUrl, providerCustomerId } = await provider.createSubscriptionCheckout({
                companyId: ctx.companyId,
                planCode,
                metrcSeats: metrcSeats as number,
                customerEmail,
                existingCustomerId: account.provider_customer_id,
                successUrl,
                cancelUrl,
            });
            if (providerCustomerId !== account.provider_customer_id || account.payment_provider !== provider.id || (!account.billing_email && customerEmail)) {
                await updateBillingAccount(ctx.companyId, {
                    payment_provider: provider.id,
                    provider_customer_id: providerCustomerId,
                    ...(!account.billing_email && customerEmail ? { billing_email: customerEmail } : {}),
                });
            }
            const response: CheckoutResponse = { checkoutUrl };
            return json(200, response);
        }

        const packCode = (body as { packCode?: unknown }).packCode;
        if (typeof packCode !== 'string' || !(packCode in CREDIT_PACKS)) return json(400, { error: `packCode must be one of ${Object.keys(CREDIT_PACKS).join(', ')}.`, code: 'PACK' });
        const { checkoutUrl } = await provider.createCreditTopUpCheckout({
            companyId: ctx.companyId,
            packCode: packCode as keyof typeof CREDIT_PACKS,
            customerId: account.provider_customer_id,
            customerEmail,
            successUrl,
            cancelUrl,
        });
        const response: CheckoutResponse = { checkoutUrl };
        return json(200, response);
    } catch (error) {
        console.error('billing-checkout error:', error);
        captureError(error, { function: 'billing-checkout' });
        const message = error instanceof Error ? error.message : '';
        if (/not configured/i.test(message)) return json(503, { error: message, code: 'PROVIDER_NOT_CONFIGURED' });
        return json(500, { error: 'Could not start the checkout.' });
    }
};
