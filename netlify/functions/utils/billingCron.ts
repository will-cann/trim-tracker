import sgMail from '@sendgrid/mail';
import {
    appBaseUrl,
    creditEngine,
    ensureIncludedCredits,
    expireTrials,
    markTrialReminderSent,
    trialDaysLeft,
    trialReminderCandidates,
    type TrialReminderDay,
} from './billing';
import { findBillingAccount, listBillingAccounts, updateBillingAccount, upsertInvoice, type BillingAccountRow } from './billingStore';
import { getBillingProvider, type BillingProvider } from './payments';
import { captureError } from './sentry';
import { CREDIT_PACKS, INCLUDED_MONTHLY_MICROCREDITS, LOW_CREDIT_FRACTION, TOPUP_EXPIRY_MONTHS, TRIAL_DAYS } from '../../../shared/billing/plans';
import type { CreditBalance, GrantCreditsFn, PaymentProviderId } from '../../../shared/billing/types';

/**
 * The daily billing pass. WS-G schedules it (`cron-billing-daily`, 06:15 UTC):
 *
 *   1. expire trials that ended without a payment method (→ read-only mode),
 *   2. email trial reminders on days 7 / 12 / 14 (once each, markers in
 *      provider_metadata.trialReminders),
 *   3. auto-reload credits for accounts that opted in and fell below their
 *      threshold (one charge per company per day, monthly cap respected,
 *      grant keyed `pi:<chargeId>` so a replay cannot double-grant),
 *   4. grant the monthly included credits to annual plans, whose Stripe
 *      invoice only pays once a year,
 *   5. top up included credits nobody else grants: the starter credits of a
 *      trial that never got them (the backfill for rows provisioned before
 *      that was unconditional) and the current month's allowance for
 *      enterprise / grandfathered / internal workspaces (keyed per month, so
 *      this is also what refreshes them each period).
 *
 * Everything is injectable so the tests run without Stripe, SendGrid or Postgres.
 */

export interface BillingEmail { to: string; subject: string; text: string; html?: string }

export interface BillingDailyDeps {
    now?: Date;
    grantCredits?: GrantCreditsFn;
    getCreditBalance?: (companyId: string) => Promise<CreditBalance>;
    provider?: (id: PaymentProviderId) => BillingProvider;
    sendEmail?: (email: BillingEmail) => Promise<{ success: boolean; error?: string }>;
}

export interface BillingDailyResult {
    expiredTrials: number;
    remindersSent: number;
    remindersSkipped: number;
    autoReloads: number;
    autoReloadFailures: number;
    annualGrants: number;
    starterGrants: number;
    enterpriseGrants: number;
    errors: string[];
}

const addMonths = (from: Date, months: number): Date => {
    const d = new Date(from);
    d.setUTCMonth(d.getUTCMonth() + months);
    return d;
};
const utcDate = (d: Date) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Trial reminder email (pure, testable)
// ---------------------------------------------------------------------------

export function renderTrialReminderEmail(day: TrialReminderDay, opts: { daysLeft: number; appUrl: string; companyName?: string | null }): { subject: string; text: string; html: string } {
    const billingUrl = `${opts.appUrl}/settings?section=billing`;
    const workspace = opts.companyName ? `the ${opts.companyName} workspace` : 'your workspace';
    const left = opts.daysLeft;
    const subject = day === 14
        ? 'Your neurocann trial has ended — activate to keep writing'
        : day === 12
            ? `${left} day${left === 1 ? '' : 's'} left on your neurocann trial`
            : `One week into your neurocann trial — ${left} days left`;
    const lines = day === 14
        ? [
            `Your 14-day trial of ${workspace} is over. Everything you entered is safe and still readable, but the workspace is read-only until a director activates it.`,
            `Activate for $50/month (floor and task users stay free; Metrc writer seats are $20/month each): ${billingUrl}`,
        ]
        : [
            `You have ${left} day${left === 1 ? '' : 's'} left on your 14-day trial of ${workspace}.`,
            `When it ends the workspace becomes read-only — nothing is deleted. Activate any time for $50/month, with unlimited free floor and task users: ${billingUrl}`,
        ];
    const text = ['Hi,', '', ...lines.flatMap(l => [l, '']), 'Reply to this email if anything is unclear.', '', '-- neurocann'].join('\n');
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937;font-size:15px;line-height:1.55;">
<p>Hi,</p>${lines.map(l => `<p>${esc(l).replace(esc(billingUrl), `<a href="${esc(billingUrl)}" style="color:#3BB570;">${esc(billingUrl)}</a>`)}</p>`).join('')}
<p style="color:#6b7280;font-size:13px;">Reply to this email if anything is unclear.</p>
<p style="font-weight:900;"><span style="color:#3BB570;">neuro</span><span style="color:#111;">cann</span></p></body></html>`;
    return { subject, text, html };
}

let sendGridReady = false;
async function sendWithSendGrid(email: BillingEmail): Promise<{ success: boolean; error?: string }> {
    const apiKey = process.env.SENDGRID_API_KEY;
    if (!apiKey || apiKey === 'stub') {
        console.log('[email:stub] billing email', { to: email.to, subject: email.subject });
        return { success: true };
    }
    if (!sendGridReady) {
        sgMail.setApiKey(apiKey);
        sendGridReady = true;
    }
    try {
        await sgMail.send({
            to: email.to,
            from: { email: process.env.SENDGRID_FROM_EMAIL || 'invites@neurocann.app', name: process.env.SENDGRID_FROM_NAME || 'neurocann' },
            ...(process.env.APP_CONTACT_EMAIL ? { replyTo: process.env.APP_CONTACT_EMAIL } : {}),
            subject: email.subject,
            text: email.text,
            ...(email.html ? { html: email.html } : {}),
        });
        return { success: true };
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : 'SendGrid send failed' };
    }
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

async function sendTrialReminders(deps: Required<Pick<BillingDailyDeps, 'now' | 'sendEmail'>>, result: BillingDailyResult): Promise<void> {
    const candidates = await trialReminderCandidates(deps.now);
    const appUrl = appBaseUrl();
    for (const c of candidates) {
        if (!c.billingEmail) {
            result.remindersSkipped += 1;
            continue;
        }
        try {
            const account = await findBillingAccount(c.companyId);
            const daysLeft = trialDaysLeft(account?.trial_ends_at ?? null, deps.now) ?? Math.max(0, TRIAL_DAYS - c.day);
            const email = renderTrialReminderEmail(c.day, { daysLeft, appUrl });
            const sent = await deps.sendEmail({ to: c.billingEmail, ...email });
            if (!sent.success) {
                result.errors.push(`reminder company=${c.companyId} day=${c.day}: ${sent.error ?? 'send failed'}`);
                continue;
            }
            await markTrialReminderSent(c.companyId, c.day);
            result.remindersSent += 1;
        } catch (err) {
            result.errors.push(`reminder company=${c.companyId} day=${c.day}: ${(err as Error).message}`);
            captureError(err, { step: 'trial_reminder', companyId: c.companyId });
        }
    }
}

export function autoReloadDue(account: BillingAccountRow, balance: CreditBalance, now: Date): { due: boolean; reason: string } {
    if (!account.auto_reload_enabled) return { due: false, reason: 'disabled' };
    if (!account.auto_reload_pack_code || !CREDIT_PACKS[account.auto_reload_pack_code]) return { due: false, reason: 'no_pack' };
    if (!account.provider_customer_id || !account.provider_payment_method_token) return { due: false, reason: 'no_payment_method' };
    if (account.subscription_status === 'canceled' || account.subscription_status === 'unpaid' || account.subscription_status === 'trial_expired') return { due: false, reason: 'inactive' };
    if (account.last_auto_reload_at && utcDate(new Date(account.last_auto_reload_at)) === utcDate(now)) return { due: false, reason: 'already_today' };
    const threshold = account.auto_reload_threshold_microcredits ?? Math.round(LOW_CREDIT_FRACTION * (account.included_monthly_microcredits || INCLUDED_MONTHLY_MICROCREDITS));
    if (balance.availableMicrocredits >= threshold) return { due: false, reason: 'above_threshold' };
    const pack = CREDIT_PACKS[account.auto_reload_pack_code];
    if (account.auto_reload_monthly_cap_cents !== null && account.auto_reload_spent_period_cents + pack.priceCents > account.auto_reload_monthly_cap_cents) {
        return { due: false, reason: 'monthly_cap' };
    }
    return { due: true, reason: 'below_threshold' };
}

async function runAutoReloads(deps: Required<Pick<BillingDailyDeps, 'now' | 'grantCredits' | 'getCreditBalance' | 'provider'>>, result: BillingDailyResult): Promise<void> {
    const accounts = await listBillingAccounts({ billingMode: ['self_serve'] });
    for (const account of accounts.filter(a => a.auto_reload_enabled)) {
        const companyId = account.company_id;
        try {
            const balance = await deps.getCreditBalance(companyId);
            const check = autoReloadDue(account, balance, deps.now);
            if (!check.due) {
                if (check.reason === 'monthly_cap') console.log(`[billing] auto-reload skipped company=${companyId}: monthly cap reached`);
                continue;
            }
            const pack = CREDIT_PACKS[account.auto_reload_pack_code!];
            const provider = deps.provider(account.payment_provider);
            const idempotencyKey = `auto:${companyId}:${utcDate(deps.now)}`;
            const charge = await provider.chargeAutoReload({
                companyId,
                providerCustomerId: account.provider_customer_id!,
                paymentMethodToken: account.provider_payment_method_token!,
                packCode: pack.code,
                idempotencyKey,
            });
            const lineItem = { description: `${pack.name} (auto-reload)`, quantity: 1, unitCents: pack.priceCents, totalCents: pack.priceCents };
            if (charge.status === 'succeeded') {
                const invoice = await upsertInvoice({
                    company_id: companyId, payment_provider: account.payment_provider, provider_invoice_id: charge.providerChargeId, provider_charge_id: charge.providerChargeId,
                    invoice_number: null, kind: 'auto_reload', status: 'paid', subtotal_cents: pack.priceCents, credit_applied_cents: 0, tax_cents: 0, total_cents: pack.priceCents,
                    line_items: [lineItem], hosted_invoice_url: null, attempt_count: 1, next_retry_at: null, failure_reason: null, period_start: null, period_end: null, paid_at: deps.now.toISOString(),
                });
                await deps.grantCredits({
                    companyId, sourceType: 'auto_reload', microcredits: pack.microcredits, idempotencyKey: `pi:${charge.providerChargeId}`,
                    expiresAt: addMonths(deps.now, TOPUP_EXPIRY_MONTHS).toISOString(), invoiceId: invoice.id, metadata: { packCode: pack.code, autoReload: true },
                });
                await updateBillingAccount(companyId, {
                    auto_reload_spent_period_cents: account.auto_reload_spent_period_cents + pack.priceCents,
                    last_auto_reload_at: deps.now.toISOString(),
                });
                result.autoReloads += 1;
                console.log(`[billing] auto-reload company=${companyId} pack=${pack.code} charge=${charge.providerChargeId}`);
            } else {
                await upsertInvoice({
                    company_id: companyId, payment_provider: account.payment_provider, provider_invoice_id: charge.providerChargeId, provider_charge_id: charge.providerChargeId,
                    invoice_number: null, kind: 'auto_reload', status: charge.status === 'pending' ? 'open' : 'failed', subtotal_cents: pack.priceCents, credit_applied_cents: 0, tax_cents: 0,
                    total_cents: pack.priceCents, line_items: [lineItem], hosted_invoice_url: null, attempt_count: 1, next_retry_at: null,
                    failure_reason: charge.status === 'failed' ? (charge.failureReason ?? 'Payment failed') : null, period_start: null, period_end: null, paid_at: null,
                });
                await updateBillingAccount(companyId, { last_auto_reload_at: deps.now.toISOString() });
                if (charge.status === 'failed') {
                    result.autoReloadFailures += 1;
                    console.warn(`[billing] auto-reload failed company=${companyId}: ${charge.failureReason}`);
                }
            }
        } catch (err) {
            result.autoReloadFailures += 1;
            result.errors.push(`auto-reload company=${companyId}: ${(err as Error).message}`);
            captureError(err, { step: 'auto_reload', companyId });
        }
    }
}

const ANNUAL_KEY = 'annualMonthsGranted';

/** Annual plans pay once; grant their monthly included credits each month of the period (idempotent, marker in provider_metadata). */
async function grantAnnualMonthlies(deps: Required<Pick<BillingDailyDeps, 'now' | 'grantCredits'>>, result: BillingDailyResult): Promise<void> {
    const accounts = await listBillingAccounts({ subscriptionStatus: ['active', 'past_due'], billingMode: ['self_serve'] });
    for (const account of accounts.filter(a => a.plan_code === 'workspace_annual' && a.current_period_start && a.current_period_end)) {
        const companyId = account.company_id;
        try {
            const start = new Date(account.current_period_start!);
            const end = new Date(account.current_period_end!);
            const marker = (account.provider_metadata[ANNUAL_KEY] ?? {}) as Record<string, number>;
            let done = Number(marker[account.current_period_start!] ?? 0);
            let granted = 0;
            for (let i = done + 1; i <= 11; i += 1) {
                const monthStart = addMonths(start, i);
                if (monthStart > deps.now || monthStart >= end) break;
                const expires = addMonths(start, i + 1) < end ? addMonths(start, i + 1) : end;
                const g = await deps.grantCredits({
                    companyId, sourceType: 'plan_monthly', microcredits: account.included_monthly_microcredits || INCLUDED_MONTHLY_MICROCREDITS,
                    idempotencyKey: `annual:${companyId}:${account.current_period_start}:m${i}`, expiresAt: expires.toISOString(), metadata: { annualMonth: i },
                });
                if (g.granted) granted += 1;
                done = i;
            }
            if (done !== Number(marker[account.current_period_start!] ?? 0)) {
                await updateBillingAccount(companyId, { provider_metadata: { ...account.provider_metadata, [ANNUAL_KEY]: { [account.current_period_start!]: done } } });
            }
            result.annualGrants += granted;
        } catch (err) {
            result.errors.push(`annual grant company=${companyId}: ${(err as Error).message}`);
            captureError(err, { step: 'annual_grant', companyId });
        }
    }
}

/** Starter credits for trials without them, this month's allowance for enterprise rows (see utils/billing.ensureIncludedCredits). */
async function grantIncludedCredits(deps: Required<Pick<BillingDailyDeps, 'now' | 'grantCredits'>>, result: BillingDailyResult): Promise<void> {
    const accounts = await listBillingAccounts();
    for (const account of accounts) {
        try {
            const out = await ensureIncludedCredits(account, { grantCredits: deps.grantCredits }, deps.now);
            if (out.starterGranted) result.starterGrants += 1;
            if (out.enterpriseGranted) result.enterpriseGrants += 1;
        } catch (err) {
            result.errors.push(`included credits company=${account.company_id}: ${(err as Error).message}`);
            captureError(err, { step: 'included_credits', companyId: account.company_id });
        }
    }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function runBillingDaily(deps: BillingDailyDeps = {}): Promise<BillingDailyResult> {
    const engine = creditEngine();
    const full = {
        now: deps.now ?? new Date(),
        grantCredits: deps.grantCredits ?? engine.grantCredits,
        getCreditBalance: deps.getCreditBalance ?? (c => engine.getCreditBalance(c)),
        provider: deps.provider ?? ((id: PaymentProviderId) => getBillingProvider(id)),
        sendEmail: deps.sendEmail ?? sendWithSendGrid,
    };
    const result: BillingDailyResult = { expiredTrials: 0, remindersSent: 0, remindersSkipped: 0, autoReloads: 0, autoReloadFailures: 0, annualGrants: 0, starterGrants: 0, enterpriseGrants: 0, errors: [] };

    try {
        result.expiredTrials = await expireTrials(full.now);
    } catch (err) {
        result.errors.push(`expireTrials: ${(err as Error).message}`);
        captureError(err, { step: 'expire_trials' });
    }
    await sendTrialReminders(full, result);
    await runAutoReloads(full, result);
    await grantAnnualMonthlies(full, result);
    await grantIncludedCredits(full, result);

    console.log(`[billing] daily run: expired=${result.expiredTrials} reminders=${result.remindersSent} autoReloads=${result.autoReloads} annualGrants=${result.annualGrants} starterGrants=${result.starterGrants} enterpriseGrants=${result.enterpriseGrants} errors=${result.errors.length}`);
    return result;
}
