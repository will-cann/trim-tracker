import { Handler } from '@netlify/functions';
import { sql } from './utils/db';
import { resolveContext } from './utils/auth';
import { findBillingAccount, updateBillingAccount, userHasMetrcSeat, type BillingAccountRow } from './utils/billingStore';
import { canManageBilling } from './utils/billing';

/** What the frontend may pass as the plan picked on /pricing before sign-up. */
interface TrialIntent { planCode: 'workspace_monthly' | 'workspace_annual'; metrcSeats: number; }

function parseTrialIntent(raw: unknown): TrialIntent | null {
    if (!raw || typeof raw !== 'object') return null;
    const { planCode, metrcSeats } = raw as { planCode?: unknown; metrcSeats?: unknown };
    if (planCode !== 'workspace_monthly' && planCode !== 'workspace_annual') return null;
    const seats = Math.max(0, Math.min(100, Math.floor(Number(metrcSeats) || 0)));
    return { planCode, metrcSeats: seats };
}

/**
 * Remember the pricing-page choice on the billing row the first time it is
 * seen (a director can still pick differently at checkout). Only self-serve
 * rows still in trial take it; nothing is written for grandfathered tenants.
 */
async function rememberTrialIntent(account: BillingAccountRow, intent: TrialIntent, companyId: string): Promise<BillingAccountRow> {
    if (account.billing_mode !== 'self_serve' || account.subscription_status !== 'trialing') return account;
    if (account.provider_metadata.trialIntent) return account;
    return updateBillingAccount(companyId, {
        provider_metadata: { ...account.provider_metadata, trialIntent: { ...intent, recordedAt: new Date().toISOString() } },
    });
}

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) {
            return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
        }

        const body = JSON.parse(event.body || '{}');
        const { name, email } = body;
        const trialIntent = parseTrialIntent(body.trialIntent);
        if (!name && !email && !trialIntent) {
            return { statusCode: 400, body: JSON.stringify({ error: 'name or email required' }) };
        }

        if (name || email) {
            // Update users table
            await sql`
                UPDATE users SET
                    name = COALESCE(${name || null}, name),
                    email = COALESCE(${email || null}, email),
                    updated_at = NOW()
                WHERE id = ${context.userId}
            `;

            // Also update linked trimmer_profile if it exists. A display name chosen in
            // Settings → Profile (migration 076) wins over Auth0's name on the roster.
            try {
                await sql`
                    UPDATE trimmer_profiles tp SET
                        name = COALESCE(u.display_name, ${name || null}, tp.name),
                        email = COALESCE(${email || null}, tp.email)
                    FROM users u
                    WHERE u.id = tp.user_id AND tp.company_id = ${context.companyId} AND tp.user_id = ${context.userId}
                `;
            } catch (err) {
                if ((err as { code?: string } | null)?.code !== '42703') throw err;
                await sql`
                    UPDATE trimmer_profiles SET
                        name = COALESCE(${name || null}, name),
                        email = COALESCE(${email || null}, email)
                    WHERE company_id = ${context.companyId} AND user_id = ${context.userId}
                `;
            }
        }

        // Billing summary (null when the company has no billing row, e.g. before migration 072).
        let billingSummary: Record<string, unknown> | null = null;
        try {
            let account = await findBillingAccount(context.companyId);
            if (account && trialIntent && canManageBilling(context.role)) {
                account = await rememberTrialIntent(account, trialIntent, context.companyId);
            }
            if (account) {
                const metrcWriteSeat = context.metrcWriteSeat ?? await userHasMetrcSeat(context.companyId, context.userId);
                billingSummary = {
                    billingMode: account.billing_mode,
                    subscriptionStatus: account.subscription_status,
                    trialEndsAt: account.trial_ends_at,
                    creditBalance: account.cached_microcredit_balance,
                    metrcWriteSeat,
                    trialIntent: account.provider_metadata.trialIntent ?? null,
                };
            }
        } catch (err) {
            console.warn('[sync-user] billing summary unavailable:', err instanceof Error ? err.message : err);
        }

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ok: true, role: context.role, departments: context.departments, billingSummary }),
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('Error syncing user:', msg);
        return {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: msg }),
        };
    }
};
