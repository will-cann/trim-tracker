import type { Handler } from '@netlify/functions';
import { authorize, resolveContext } from './utils/auth';
import { billingErrorBody, findCompanyUser, jsonResponse as json, metrcSeatSummary } from './utils/billing';
import { countAssignedMetrcSeats, findBillingAccount, updateBillingAccount, userHasMetrcSeat, setUserMetrcSeat, type BillingAccountRow } from './utils/billingStore';
import { getBillingProvider, type SeatChangeOpts } from './utils/payments';
import { captureError } from './utils/sentry';
import { METRC_SEAT } from '../../shared/billing/plans';
import type { MetrcSeatChangeRequest, MetrcSeatChangeResponse, MetrcSeatPreviewRequest, ProrationPreview } from '../../shared/billing/types';

/**
 * Metrc writer seats ($20/mo per named user who may mutate Metrc through NeuroCann).
 *
 *   GET   → `MetrcSeatSummary` (any role; the Team page shows who holds a seat)
 *   POST  `{ seats }` → `ProrationPreview` (director or admin)
 *   PATCH `{ userId, enabled }` → `MetrcSeatChangeResponse` (director or admin)
 *
 * Enabling a seat on a self-serve workspace needs an active (or past-due,
 * in grace) subscription; when every paid seat is taken the provider quantity
 * is raised first (prorated, invoiced immediately), then the user is flagged.
 * Disabling frees the seat and lowers the quantity to what is assigned.
 * Grandfathered / enterprise accounts skip the provider entirely.
 */

const MANAGE_ROLE = 'director';

const parseBody = <T>(raw: string | null | undefined): T | null => {
    try {
        return JSON.parse(raw || '{}') as T;
    } catch {
        return null;
    }
};

const items = (account: BillingAccountRow): Record<string, string> => {
    const v = account.provider_metadata.items;
    return v && typeof v === 'object' ? { ...(v as Record<string, string>) } : {};
};

const subscribed = (account: BillingAccountRow | null): boolean =>
    Boolean(account && account.billing_mode === 'self_serve' && account.provider_subscription_id && (account.subscription_status === 'active' || account.subscription_status === 'past_due'));

const selfServe = (account: BillingAccountRow | null) => !account || account.billing_mode === 'self_serve';

export const handler: Handler = async (event) => {
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        const account = await findBillingAccount(ctx.companyId);

        if (event.httpMethod === 'GET') {
            return json(200, await metrcSeatSummary(ctx.companyId, account));
        }
        if (authorize(ctx, MANAGE_ROLE)) return json(403, { error: `Changing Metrc writer seats needs the ${MANAGE_ROLE} or admin role; you are ${ctx.role}.`, code: 'ROLE' });

        if (event.httpMethod === 'POST') {
            const body = parseBody<Partial<MetrcSeatPreviewRequest>>(event.body);
            if (!body) return json(400, { error: 'Invalid JSON body.' });
            const seats = body.seats;
            if (!Number.isInteger(seats) || (seats as number) < 0 || (seats as number) > METRC_SEAT.maxQuantity) {
                return json(400, { error: `seats must be a whole number from 0 to ${METRC_SEAT.maxQuantity}.`, code: 'SEATS' });
            }
            const seatsAfter = seats as number;
            const price = account?.metrc_seat_price_cents ?? METRC_SEAT.priceCents;
            if (!subscribed(account)) {
                const preview: ProrationPreview = {
                    seatsBefore: account?.paid_metrc_seats ?? 0,
                    seatsAfter,
                    immediateChargeCents: 0,
                    nextInvoiceCents: selfServe(account) ? (account?.base_price_cents ?? 5000) + seatsAfter * price : 0,
                    nextInvoiceAt: account?.current_period_end ?? null,
                    currency: 'usd',
                };
                return json(200, preview);
            }
            const opts: SeatChangeOpts = { companyId: ctx.companyId, providerSubscriptionId: account!.provider_subscription_id!, providerItems: items(account!), seatsAfter };
            const preview = await getBillingProvider(account!.payment_provider).previewMetrcSeatChange(opts);
            return json(200, preview);
        }

        if (event.httpMethod === 'PATCH') {
            const body = parseBody<Partial<MetrcSeatChangeRequest>>(event.body);
            if (!body) return json(400, { error: 'Invalid JSON body.' });
            if (typeof body.userId !== 'string' || !body.userId.trim()) return json(400, { error: 'userId is required.', code: 'USER' });
            if (typeof body.enabled !== 'boolean') return json(400, { error: 'enabled must be true or false.', code: 'ENABLED' });
            const userId = body.userId.trim();
            const user = await findCompanyUser(ctx.companyId, userId);
            if (!user) return json(404, { error: 'That user is not in this workspace.', code: 'USER' });

            const already = await userHasMetrcSeat(ctx.companyId, userId);
            let invoiceId: string | null = null;
            let paidImmediately = false;

            if (body.enabled && !already) {
                const assigned = await countAssignedMetrcSeats(ctx.companyId);
                const seatsAfter = assigned + 1;
                if (selfServe(account)) {
                    if (!subscribed(account)) {
                        const status = account?.subscription_status ?? 'trialing';
                        const error = status === 'trialing'
                            ? 'Metrc writer seats are part of the paid workspace. Activate the workspace in Settings → Billing, then add the seat.'
                            : 'Metrc writer seats need an active subscription. Update billing in Settings → Billing first.';
                        return json(402, billingErrorBody(status === 'trial_expired' ? 'TRIAL_EXPIRED' : 'SUBSCRIPTION_INACTIVE', error, account));
                    }
                    if (seatsAfter > account!.paid_metrc_seats) {
                        const result = await getBillingProvider(account!.payment_provider).updateMetrcSeatQuantity({
                            companyId: ctx.companyId, providerSubscriptionId: account!.provider_subscription_id!, providerItems: items(account!), seatsAfter,
                        });
                        invoiceId = result.invoiceId ?? null;
                        paidImmediately = result.paidImmediately;
                        await updateBillingAccount(ctx.companyId, {
                            paid_metrc_seats: seatsAfter,
                            ...(result.providerItems ? { provider_metadata: { ...account!.provider_metadata, items: result.providerItems } } : {}),
                        });
                    }
                } else if (account && seatsAfter > account.paid_metrc_seats) {
                    await updateBillingAccount(ctx.companyId, { paid_metrc_seats: seatsAfter });
                }
                await setUserMetrcSeat(ctx.companyId, userId, true, ctx.userId);
            } else if (!body.enabled && already) {
                await setUserMetrcSeat(ctx.companyId, userId, false, ctx.userId);
                const assigned = await countAssignedMetrcSeats(ctx.companyId);
                if (account && account.paid_metrc_seats > assigned) {
                    if (subscribed(account)) {
                        const result = await getBillingProvider(account.payment_provider).updateMetrcSeatQuantity({
                            companyId: ctx.companyId, providerSubscriptionId: account.provider_subscription_id!, providerItems: items(account), seatsAfter: assigned,
                        });
                        invoiceId = result.invoiceId ?? null;
                        paidImmediately = result.paidImmediately;
                        await updateBillingAccount(ctx.companyId, {
                            paid_metrc_seats: assigned,
                            ...(result.providerItems ? { provider_metadata: { ...account.provider_metadata, items: result.providerItems } } : {}),
                        });
                    } else if (!selfServe(account)) {
                        await updateBillingAccount(ctx.companyId, { paid_metrc_seats: assigned });
                    }
                }
            }

            const refreshed = await findBillingAccount(ctx.companyId);
            const response: MetrcSeatChangeResponse = { seats: await metrcSeatSummary(ctx.companyId, refreshed), invoiceId, paidImmediately };
            return json(200, response);
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        console.error('billing-metrc-seats error:', error);
        captureError(error, { function: 'billing-metrc-seats' });
        return json(500, { error: 'Could not change Metrc writer seats.' });
    }
};
