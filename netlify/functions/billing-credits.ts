import type { Handler } from '@netlify/functions';
import { authorize, resolveContext } from './utils/auth';
import { autoReloadConfigFor, creditEngine, jsonResponse as json } from './utils/billing';
import { findBillingAccount, updateBillingAccount, type BillingAccountPatch } from './utils/billingStore';
import { captureError } from './utils/sentry';
import { CREDIT_PACKS, type CreditPackCode } from '../../shared/billing/plans';
import { billingPeriodFor } from '../../shared/billing/period';
import type { AutoReloadConfig, AutoReloadPatch, CreditBalance, CreditUsageBreakdown } from '../../shared/billing/types';

/**
 * Director or admin.
 *   GET ?from&to → `CreditUsageBreakdown & { balance: CreditBalance }`
 *       (defaults to the billing period from shared/billing/period.ts: the trial, the
 *       provider's current period, else the UTC calendar month; max 366 days)
 *   PATCH `AutoReloadPatch` → `AutoReloadConfig`
 *       enabling needs a pack, a threshold and a saved payment method;
 *       the monthly cap, when set, must cover at least one pack.
 */

const MANAGE_ROLE = 'director';
const DAY_MS = 86_400_000;

const parseBody = <T>(raw: string | null | undefined): T | null => {
    try {
        return JSON.parse(raw || '{}') as T;
    } catch {
        return null;
    }
};

function parseDate(v: string | undefined, fallback: Date): Date | null {
    if (!v) return fallback;
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? new Date(ms) : null;
}

export const handler: Handler = async (event) => {
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Sign in first.' });
        if (authorize(ctx, MANAGE_ROLE)) return json(403, { error: `Credit usage and auto-reload need the ${MANAGE_ROLE} or admin role; you are ${ctx.role}.`, code: 'ROLE' });

        const account = await findBillingAccount(ctx.companyId);
        const engine = creditEngine();

        if (event.httpMethod === 'GET') {
            const period = billingPeriodFor({
                subscriptionStatus: account?.subscription_status ?? 'active',
                trialEndsAt: account?.trial_ends_at ?? null,
                currentPeriodStart: account?.current_period_start ?? null,
                currentPeriodEnd: account?.current_period_end ?? null,
            });
            const from = parseDate(event.queryStringParameters?.from, new Date(period.start));
            const to = parseDate(event.queryStringParameters?.to, new Date(period.end));
            if (!from || !to) return json(400, { error: 'from and to must be ISO dates.', code: 'RANGE' });
            if (to.getTime() < from.getTime()) return json(400, { error: 'to must be after from.', code: 'RANGE' });
            if (to.getTime() - from.getTime() > 366 * DAY_MS) return json(400, { error: 'The range cannot exceed 366 days.', code: 'RANGE' });
            const [breakdown, balance] = await Promise.all([
                engine.getUsageBreakdown(ctx.companyId, from.toISOString(), to.toISOString()),
                engine.getCreditBalance(ctx.companyId),
            ]);
            const response: CreditUsageBreakdown & { balance: CreditBalance } = { ...breakdown, balance };
            return json(200, response);
        }

        if (event.httpMethod === 'PATCH') {
            if (!account) return json(404, { error: 'This workspace has no billing account yet.', code: 'NO_ACCOUNT' });
            const body = parseBody<AutoReloadPatch>(event.body);
            if (!body) return json(400, { error: 'Invalid JSON body.' });
            const patch: BillingAccountPatch = {};

            if (body.packCode !== undefined) {
                if (body.packCode !== null && !CREDIT_PACKS[body.packCode as CreditPackCode]) {
                    return json(400, { error: `packCode must be one of ${Object.keys(CREDIT_PACKS).join(', ')}, or null.`, code: 'PACK' });
                }
                patch.auto_reload_pack_code = body.packCode;
            }
            if (body.thresholdMicrocredits !== undefined) {
                const t = body.thresholdMicrocredits;
                if (t !== null && (!Number.isInteger(t) || t < 0 || t > 1_000_000_000)) return json(400, { error: 'thresholdMicrocredits must be a whole number of microcredits ≥ 0, or null.', code: 'THRESHOLD' });
                patch.auto_reload_threshold_microcredits = t;
            }
            if (body.monthlyCapCents !== undefined) {
                const cap = body.monthlyCapCents;
                if (cap !== null && (!Number.isInteger(cap) || cap < 0)) return json(400, { error: 'monthlyCapCents must be a whole number of cents ≥ 0, or null.', code: 'CAP' });
                patch.auto_reload_monthly_cap_cents = cap;
            }
            if (body.enabled !== undefined) {
                if (typeof body.enabled !== 'boolean') return json(400, { error: 'enabled must be true or false.', code: 'ENABLED' });
                patch.auto_reload_enabled = body.enabled;
            }

            const next = { ...account, ...patch };
            const pack = next.auto_reload_pack_code ? CREDIT_PACKS[next.auto_reload_pack_code] : null;
            if (next.auto_reload_monthly_cap_cents !== null && pack && next.auto_reload_monthly_cap_cents < pack.priceCents) {
                return json(400, { error: `The monthly cap must cover at least one ${pack.name} ($${(pack.priceCents / 100).toFixed(2)}).`, code: 'CAP' });
            }
            if (next.auto_reload_enabled) {
                if (!pack) return json(400, { error: 'Choose a credit pack before turning auto-reload on.', code: 'PACK' });
                if (next.auto_reload_threshold_microcredits === null) return json(400, { error: 'Set the balance that triggers a reload before turning auto-reload on.', code: 'THRESHOLD' });
                if (account.billing_mode === 'self_serve' && !account.provider_payment_method_token) {
                    return json(409, { error: 'Auto-reload charges the saved payment method. Activate the workspace (or add a card in Manage billing) first.', code: 'PAYMENT_METHOD_REQUIRED' });
                }
            }

            const updated = Object.keys(patch).length ? await updateBillingAccount(ctx.companyId, patch) : account;
            const response: AutoReloadConfig = autoReloadConfigFor(updated);
            return json(200, response);
        }

        return { statusCode: 405, body: 'Method Not Allowed' };
    } catch (error) {
        console.error('billing-credits error:', error);
        captureError(error, { function: 'billing-credits' });
        return json(500, { error: 'Internal server error' });
    }
};
