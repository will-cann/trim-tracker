import type { AuthenticatedContext, Department, Role } from './auth';
import { findBillingAccount, userHasMetrcSeat, type BillingAccountRow } from './billingStore';
import { isPersonalCredentials, resolveMetrcCredentials, type MetrcCredentials } from './metrcConnections';
import { grantsAction, t3PackagePermissions, withT3 } from './t3';
import type { BillingEnforcement, BillingErrorBody, BillingErrorCode } from '../../../shared/billing/types';

/**
 * Who may write to Metrc through NeuroCann, and whether a company's
 * background Metrc sync is paid for. Builds on metrcConnections.ts (keys)
 * and billingStore.ts (subscription + seats); owns no SQL of its own.
 *
 * The commercial rule (docs/briefs/self-serve-billing-brief.md §2): reading
 * the synced mirror and doing floor work is free for everyone; a Metrc
 * *mutation* needs a named person with a paid Metrc Writer seat and their own
 * Metrc login, so Metrc's audit trail names them and NeuroCann's T3+ seat
 * spend is covered. Grandfathered / enterprise / internal accounts, companies
 * with no billing row, and shadow mode never get a billing refusal — only the
 * role and T3 checks still apply to them.
 */

// ── Shadow mode ────────────────────────────────────────────────────────────

/**
 * Enforcement is off unless BILLING_SHADOW_MODE=false; with DEV_BYPASS_AUTH
 * the developer must also opt in with DEV_ENFORCE_BILLING=true. Same rule as
 * utils/aiCredits.isShadowMode (WS-B); kept local so this module has no
 * dependency on the credits engine.
 */
export function billingShadowMode(): boolean {
    if (process.env.BILLING_SHADOW_MODE !== 'false') return true;
    return process.env.DEV_BYPASS_AUTH === 'true' && process.env.DEV_ENFORCE_BILLING !== 'true';
}

// ── Workspace subscription ─────────────────────────────────────────────────

export const UPGRADE_PATH = '/settings?section=billing';

/** A billing refusal, shaped for a 402 body (`BillingErrorBody`). */
export interface BillingRefusal {
    statusCode: 402;
    code: BillingErrorCode;
    error: string;
    body: BillingErrorBody;
}

/**
 * Accounts billing never blocks: no row (pre-migration or not yet
 * provisioned), anything other than self-serve, or shadow mode.
 */
export const billingBypassed = (account: BillingAccountRow | null): boolean =>
    account === null || account.billing_mode !== 'self_serve' || billingShadowMode();

const subscriptionLive = (account: BillingAccountRow, now: Date): boolean => {
    switch (account.subscription_status) {
        case 'trialing':
        case 'active':
            return true;
        case 'past_due':
            return account.grace_period_ends_at === null || new Date(account.grace_period_ends_at) > now;
        default:
            return false;
    }
};

export function enforcementFor(account: BillingAccountRow | null, now = new Date()): BillingEnforcement {
    const shadow = billingShadowMode();
    if (billingBypassed(account)) {
        return { shadowMode: shadow, writesAllowed: true, aiAllowed: true, metrcMutationsAllowed: true };
    }
    const live = subscriptionLive(account!, now);
    return { shadowMode: shadow, writesAllowed: live, aiAllowed: live, metrcMutationsAllowed: live };
}

const billingRefusal = (account: BillingAccountRow | null, code: BillingErrorCode, error: string): BillingRefusal => ({
    statusCode: 402,
    code,
    error,
    body: {
        error,
        code,
        billing: { subscriptionStatus: account?.subscription_status ?? 'active', trialEndsAt: account?.trial_ends_at ?? null },
        upgradePath: UPGRADE_PATH,
    },
});

export type WorkspaceGate =
    | { ok: true; account: BillingAccountRow | null; enforcement: BillingEnforcement }
    | ({ ok: false } & BillingRefusal);

/**
 * Is the workspace subscription in a state that allows writes? Same rule as
 * utils/billing.assertWorkspaceActive (WS-C), implemented here against the
 * store so this branch stands alone; WS-G may swap the import.
 */
export async function workspaceGate(companyId: string, now = new Date()): Promise<WorkspaceGate> {
    const account = await findBillingAccount(companyId);
    const enforcement = enforcementFor(account, now);
    if (billingBypassed(account) || subscriptionLive(account!, now)) return { ok: true, account, enforcement };
    if (account!.subscription_status === 'trial_expired') {
        return { ok: false, ...billingRefusal(account, 'TRIAL_EXPIRED', 'Your free trial has ended. Activate the workspace in Settings → Billing to keep writing to Metrc.') };
    }
    return { ok: false, ...billingRefusal(account, 'SUBSCRIPTION_INACTIVE', 'The workspace subscription is not active. A director can fix this in Settings → Billing.') };
}

// ── Seats ──────────────────────────────────────────────────────────────────

/** A paid subscription with at least one Metrc Writer seat bought. */
const seatsPaidFor = (account: BillingAccountRow): boolean =>
    (account.subscription_status === 'active' || account.subscription_status === 'past_due') && account.paid_metrc_seats >= 1;

export type RegistrationGate =
    | { ok: true; reason: 'paid_seat' | 'grandfathered' | 'shadow' }
    | ({ ok: false } & BillingRefusal);

/**
 * May this company have T3 register a Metrc login under NeuroCann's
 * organisation (which consumes one of our paid T3+ seats)? Only once there is
 * a paying subscription with a Metrc Writer seat — a free trial must never
 * draw down the seat pool. Pasting a BYO T3 key is never gated here.
 */
export async function canRegisterMetrcLogin(companyId: string): Promise<RegistrationGate> {
    const account = await findBillingAccount(companyId);
    if (account === null || account.billing_mode !== 'self_serve') return { ok: true, reason: 'grandfathered' };
    if (seatsPaidFor(account)) return { ok: true, reason: 'paid_seat' };
    if (billingShadowMode()) return { ok: true, reason: 'shadow' };
    return {
        ok: false,
        ...billingRefusal(account, 'METRC_SEAT_REQUIRED', 'Signing in with a Metrc login uses one of NeuroCann\'s T3+ seats, so it needs an active workspace with at least one Metrc Writer seat. Add a payment method and a Metrc Writer seat in Settings → Billing first, or paste your own T3 secret key instead.'),
    };
}

export type SeatGate =
    | { ok: true; account: BillingAccountRow | null; seat: boolean; reason: 'paid_seat' | 'bypass' }
    | ({ ok: false } & BillingRefusal);

/**
 * Workspace active, then the person holds a paid seat — the two billing
 * facts a Metrc write and a personal connection both need. `seat` says
 * whether they really hold one even when billing is bypassed, so the UI
 * can tell a grandfathered director "you're writing under the company key".
 */
export async function seatGate(ctx: Pick<AuthenticatedContext, 'companyId' | 'userId'>): Promise<SeatGate> {
    const workspace = await workspaceGate(ctx.companyId);
    if (!workspace.ok) return workspace;
    const seat = await userHasMetrcSeat(ctx.companyId, ctx.userId);
    if (seat) return { ok: true, account: workspace.account, seat, reason: 'paid_seat' };
    if (billingBypassed(workspace.account)) return { ok: true, account: workspace.account, seat, reason: 'bypass' };
    return {
        ok: false,
        ...billingRefusal(workspace.account, 'METRC_SEAT_REQUIRED', 'Writing to Metrc needs a Metrc Writer seat ($20/mo per named user). A director can assign one to you in Settings → Team.'),
    };
}

// ── Mutations ──────────────────────────────────────────────────────────────

export type MetrcMutationAction =
    | 'new_transfer' | 'create_package' | 'adjust_package' | 'finish_package'
    | 'harvest' | 'plant_phase' | 'destroy_plants' | 'receive_transfer';

export type MetrcMutationGate =
    | { ok: true; creds: MetrcCredentials; writer: { userId: string }; enforcement: BillingEnforcement }
    | { ok: false; statusCode: 402 | 403 | 503; code: BillingErrorCode | 'ROLE' | 'NOT_CONFIGURED' | 'NO_T3_PERMISSION' | 'READ_ONLY'; error: string; body?: BillingErrorBody };

/** Roles that may write to Metrc without a department match. */
const MUTATION_BYPASS_ROLES: ReadonlySet<Role> = new Set<Role>(['admin', 'director']);
/** Departments whose managers may write to Metrc. */
const MUTATION_DEPARTMENTS: ReadonlySet<Department> = new Set<Department>(['compliance', 'post_harvest']);

/**
 * Role and department check for a Metrc write, independent of billing:
 * admin / director always; a department manager in compliance or
 * post-harvest; never a technician (they queue the work for a writer).
 */
export function roleMayMutate(ctx: Pick<AuthenticatedContext, 'role' | 'departments'>): boolean {
    if (MUTATION_BYPASS_ROLES.has(ctx.role)) return true;
    if (ctx.role !== 'department_manager') return false;
    return (ctx.departments ?? []).some(d => MUTATION_DEPARTMENTS.has(d));
}

/** The T3 permission string a write needs, where one exists on the packages view. */
const T3_PERMISSION_FOR_ACTION: Partial<Record<MetrcMutationAction, string>> = {
    new_transfer: 'new_transfer',
};

/**
 * May `ctx` perform `action` on `licenseNumber` right now, and with which key?
 * Checks, in order: workspace subscription → role / department → paid seat →
 * personal connection → the T3 permission on that licence. Returns the
 * credentials the write must be made with (the writer's own key, or the
 * company key only where billing is bypassed and they have none).
 */
export async function authorizeMetrcMutation(ctx: AuthenticatedContext, action: MetrcMutationAction, licenseNumber: string): Promise<MetrcMutationGate> {
    const workspace = await workspaceGate(ctx.companyId);
    if (!workspace.ok) return { ok: false, statusCode: 402, code: workspace.code, error: workspace.error, body: workspace.body };
    const { account, enforcement } = workspace;

    if (!roleMayMutate(ctx)) {
        return {
            ok: false,
            statusCode: 403,
            code: 'ROLE',
            error: `Writing to Metrc needs a director, admin, or a compliance / post-harvest manager with a Metrc Writer seat; you are ${ctx.role}.`,
        };
    }

    const bypass = billingBypassed(account);
    const seat = await userHasMetrcSeat(ctx.companyId, ctx.userId);
    if (!seat && !bypass) {
        const r = billingRefusal(account, 'METRC_SEAT_REQUIRED', 'Writing to Metrc needs a Metrc Writer seat ($20/mo per named user). A director can assign one to you in Settings → Team.');
        return { ok: false, statusCode: 402, code: r.code, error: r.error, body: r.body };
    }

    const creds = await resolveMetrcCredentials(ctx.companyId, { userId: ctx.userId, forMutation: true });
    if (!creds) {
        return { ok: false, statusCode: 503, code: 'NOT_CONFIGURED', error: 'No Metrc connection for your company. A director can connect one in Settings → Metrc.' };
    }
    if (!isPersonalCredentials(creds) && !bypass) {
        const r = billingRefusal(account, 'METRC_CONNECTION_REQUIRED', 'Metrc records every write under the login that made it, so connect your own Metrc login in Settings → Metrc before submitting.');
        return { ok: false, statusCode: 402, code: r.code, error: r.error, body: r.body };
    }
    if (creds.mode === 'read-only') {
        const who = isPersonalCredentials(creds) ? 'Your Metrc connection' : 'This Metrc connection';
        return { ok: false, statusCode: 403, code: 'READ_ONLY', error: `${who} is read-only: it can validate but not write to Metrc. Allow transfers on it in Settings → Metrc.` };
    }

    const needed = T3_PERMISSION_FOR_ACTION[action];
    if (needed) {
        const permissions = await withT3(creds, () => t3PackagePermissions(licenseNumber));
        if (!grantsAction(permissions, needed)) {
            const login = isPersonalCredentials(creds) ? 'Your Metrc login' : 'The Metrc login behind the company key';
            return { ok: false, statusCode: 403, code: 'NO_T3_PERMISSION', error: `${login} cannot ${action.replace(/_/g, ' ')} on ${licenseNumber} in Metrc. Ask your Metrc administrator for that permission.` };
        }
    }

    if (!seat && bypass) {
        console.log(`[metrc-authz] ${action} on ${licenseNumber} by ${ctx.userId} (${ctx.role}) without a paid seat — allowed (${account === null ? 'no billing row' : account.billing_mode !== 'self_serve' ? account.billing_mode : 'shadow'}), key=${isPersonalCredentials(creds) ? 'personal' : creds.source === 'connection' ? 'company' : 'env'}`);
    }
    return { ok: true, creds, writer: { userId: ctx.userId }, enforcement };
}

// ── Sync billability ───────────────────────────────────────────────────────

export type SyncBillability =
    | { ok: true; reason: 'paid_seat' | 'byo_key' | 'env_key' | 'grandfathered' | 'shadow' }
    | { ok: false; code: 'METRC_SYNC_UNBILLABLE'; error: string; body: BillingErrorBody };

/**
 * Running the 15-minute Metrc mirror costs NeuroCann a T3+ seat unless the
 * facility brought its own key. It is covered when the company pays for at
 * least one Metrc Writer seat, when the connection is a pasted (BYO) key or
 * the deploy's own key, or when billing does not apply to the company.
 */
export async function isMetrcSyncBillable(companyId: string, creds: MetrcCredentials): Promise<SyncBillability> {
    const account = await findBillingAccount(companyId);
    if (account && account.paid_metrc_seats >= 1) return { ok: true, reason: 'paid_seat' };
    if (creds.source === 'connection' && !creds.connection.t3_seat_registered) return { ok: true, reason: 'byo_key' };
    if (creds.source === 'env') return { ok: true, reason: 'env_key' };
    if (account === null || account.billing_mode !== 'self_serve') return { ok: true, reason: 'grandfathered' };
    if (billingShadowMode()) return { ok: true, reason: 'shadow' };
    const error = 'The Metrc sync runs on a T3+ seat NeuroCann pays for. Add a Metrc Writer seat (or a Metrc Sync Connection seat) in Settings → Billing, or connect your own T3 secret key in Settings → Metrc.';
    return {
        ok: false,
        code: 'METRC_SYNC_UNBILLABLE',
        error,
        body: { error, code: 'METRC_SYNC_UNBILLABLE', billing: { subscriptionStatus: account.subscription_status, trialEndsAt: account.trial_ends_at }, upgradePath: UPGRADE_PATH },
    };
}
