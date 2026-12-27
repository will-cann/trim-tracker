import type { Handler } from '@netlify/functions';
import { runBillingDaily } from './utils/billingCron';

/**
 * Scheduled (netlify.toml, daily 06:15 UTC): the self-serve billing pass —
 * expire lapsed trials, send the day-7 / 12 / 14 trial reminders, run
 * auto-reload top-ups, grant annual plans their monthly included credits, and
 * top up included credits nobody else grants (missing trial starter credits,
 * the enterprise / grandfathered monthly allowance).
 * No auth: Netlify invokes it on the schedule and answers direct HTTP calls
 * to a scheduled function with an empty 403. Everything it does is
 * idempotent (see utils/billingCron.ts), so a re-run is safe.
 */
export const handler: Handler = async () => {
    try {
        const result = await runBillingDaily();
        return { statusCode: 200, body: JSON.stringify({ ok: result.errors.length === 0, ...result }) };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('[cron-billing-daily] error', msg);
        return { statusCode: 500, body: JSON.stringify({ error: 'Billing daily run failed', detail: msg }) };
    }
};

// Netlify scheduled function — daily at 06:15 UTC (also declared in netlify.toml).
export const config = {
    schedule: '15 6 * * *',
};
