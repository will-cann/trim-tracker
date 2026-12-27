import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, ExternalLink, Loader2, RefreshCw, Users, X } from 'lucide-react';
import { useBilling, isSelfServe } from '../../contexts/BillingContext';
import { useAuth } from '../../contexts/authContext';
import {
    getCreditUsage, listInvoices, openPortal, startCheckout, updateAutoReload, readTrialIntent, clearTrialIntent,
    type CreditUsageResponse,
} from '../../services/billingApi';
import {
    CREDIT_PACKS, GRACE_PERIOD_DAYS, METRC_SEAT, PLANS, TRIAL_DAYS, formatCredits, microcreditsToRetailUsd,
    type AiWorkflow, type CreditPackCode,
} from '../../../shared/billing/plans';
import type { AutoReloadConfig, BillingInvoiceDto, BillingStatus, SubscriptionStatus } from '../../../shared/billing/types';
import { CreditTopUpCard, PACK_ORDER, fmtUsd } from '../billing/CreditTopUpCard';
import type { SettingsSection } from './SettingsNav';
import { CONTACT_PATH, PRIVACY_PATH, REFUNDS_PATH, TERMS_PATH } from '../../../shared/site/publicPaths';
import { SUPPORT_EMAIL } from '../../../shared/legal/company';

/** Policies a paying customer may need from the billing page; they open in a new tab so the settings view stays put. */
const BillingPolicyLinks: React.FC = () => (
    <p className="billing-plan-note flex flex-wrap items-center gap-x-3 gap-y-1 pt-2">
        <a href={TERMS_PATH} target="_blank" rel="noopener noreferrer" className="billing-link">Terms of Service <ExternalLink size={11} /></a>
        <a href={PRIVACY_PATH} target="_blank" rel="noopener noreferrer" className="billing-link">Privacy Policy <ExternalLink size={11} /></a>
        <a href={REFUNDS_PATH} target="_blank" rel="noopener noreferrer" className="billing-link">Refunds &amp; cancellation <ExternalLink size={11} /></a>
        <a href={CONTACT_PATH} target="_blank" rel="noopener noreferrer" className="billing-link">Contact <ExternalLink size={11} /></a>
        <span className="sync-muted">Billing questions: {SUPPORT_EMAIL}</span>
    </p>
);

/**
 * Settings → Billing. Plan and trial state, Stripe Checkout / portal entry
 * points, the AI credit balance and usage, top-up packs and auto-reload,
 * invoices, and a Metrc writer seat summary that hands off to Team.
 * Non-directors see a read-only version (no checkout, no packs, no invoices).
 */

interface Props {
    onViewChange?: (view: string) => void;
    onOpenSection?: (section: SettingsSection) => void;
}

type PlanChoice = 'workspace_monthly' | 'workspace_annual';

const WORKFLOW_LABEL: Record<AiWorkflow, string> = {
    ai_chat: 'Chat',
    pick_list_parse: 'Pick list PDFs',
    invoice_parse: 'Invoices',
    room_schematic: 'Room schematics',
    product_match: 'Product matching',
    report_generate: 'Reports',
    vendor_menu_parse: 'Vendor menus',
    inbound_menu_parse: 'Inbound email menus',
    voice_stt: 'Voice transcription',
};

const STATUS_LABEL: Record<SubscriptionStatus, string> = {
    trialing: 'Free trial',
    active: 'Active',
    past_due: 'Past due',
    trial_expired: 'Trial ended',
    canceled: 'Canceled',
    unpaid: 'Unpaid',
};

const STATUS_COLOR: Record<SubscriptionStatus, string> = {
    trialing: '#1C9EFF',
    active: '#3BB570',
    past_due: '#E0863A',
    trial_expired: '#DF5B59',
    canceled: '#959595',
    unpaid: '#DF5B59',
};

const fmtDate = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';

const fmtDay = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—';

const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();

const planLabel = (s: BillingStatus): string => {
    if (s.planCode === 'trial') return `${TRIAL_DAYS}-day free trial`;
    if (s.planCode === 'enterprise') return s.billingMode === 'grandfathered' ? 'Founding partner plan' : 'Enterprise';
    return PLANS[s.planCode].name;
};

const priceLine = (s: BillingStatus): string | null => {
    if (s.planCode === 'workspace_annual') return `${fmtUsd(PLANS.workspace_annual.priceCents)}/yr`;
    if (s.planCode === 'workspace_monthly') return `${fmtUsd(s.basePriceCents)}/mo`;
    return null;
};

/** Price · renews/ends date · seats for an active plan; parts without data (no period on an enterprise row) are left out. */
const activeLine = (s: BillingStatus): string => [
    priceLine(s),
    s.currentPeriodEnd ? `${s.cancelAtPeriodEnd ? 'ends' : 'renews'} ${fmtDate(s.currentPeriodEnd)}` : null,
    s.paidMetrcSeats > 0 ? `${s.paidMetrcSeats} Metrc writer seat${s.paidMetrcSeats === 1 ? '' : 's'} (${fmtUsd(s.metrcSeatPriceCents)}/mo each)` : null,
].filter(Boolean).join(' · ');

export const BillingSection: React.FC<Props> = ({ onViewChange, onOpenSection }) => {
    const { status, loading, error, refresh, checkoutOutcome, dismissCheckoutOutcome } = useBilling();
    const { user } = useAuth();
    const canManage = status ? status.canManage : user?.role === 'admin' || user?.role === 'director';

    const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
    const [busy, setBusy] = useState<'checkout' | 'portal' | null>(null);
    const [planChoice, setPlanChoice] = useState<PlanChoice>(() => readTrialIntent()?.planCode ?? 'workspace_monthly');
    const [seats, setSeats] = useState<number>(() => readTrialIntent()?.metrcSeats ?? 0);
    const [usage, setUsage] = useState<CreditUsageResponse | null>(null);
    const [usageError, setUsageError] = useState<string | null>(null);
    const [invoices, setInvoices] = useState<BillingInvoiceDto[] | null>(null);

    const selfServe = isSelfServe(status);
    const sub = status?.subscriptionStatus;
    const needsActivation = selfServe && (sub === 'trialing' || sub === 'trial_expired' || sub === 'canceled');
    const needsPayment = selfServe && (sub === 'past_due' || sub === 'unpaid');

    // A checkout return (`?billing=success|cancel`) shows until dismissed or until another message replaces it.
    const shownMessage = message ?? (
        checkoutOutcome === 'success'
            ? { tone: 'ok' as const, text: 'Payment received. Your workspace updates as soon as the payment provider confirms — usually within a few seconds.' }
            : checkoutOutcome === 'cancel'
                ? { tone: 'warn' as const, text: 'Checkout canceled. Nothing was charged.' }
                : null
    );
    const clearMessage = () => { setMessage(null); dismissCheckoutOutcome(); };

    const loadUsage = useCallback(async () => {
        if (!status) return;
        try {
            const from = status.currentPeriodStart ?? isoDaysAgo(30);
            const to = new Date().toISOString();
            setUsage(await getCreditUsage(from, to));
            setUsageError(null);
        } catch (err) {
            setUsageError(err instanceof Error ? err.message : 'Could not load usage.');
        }
    }, [status]);

    const loadInvoices = useCallback(async () => {
        if (!status || !canManage) return;
        try { setInvoices(await listInvoices()); } catch { setInvoices([]); }
    }, [status, canManage]);

    useEffect(() => { void loadUsage(); }, [loadUsage]);
    useEffect(() => { void loadInvoices(); }, [loadInvoices]);

    const activate = async () => {
        setBusy('checkout');
        setMessage(null);
        try {
            const { checkoutUrl } = await startCheckout({
                kind: 'subscription', planCode: planChoice, metrcSeats: seats,
                successPath: '/settings?section=billing&billing=success', cancelPath: '/settings?section=billing&billing=cancel',
            });
            clearTrialIntent();
            window.location.assign(checkoutUrl);
        } catch (err) {
            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Could not start checkout.' });
            setBusy(null);
        }
    };

    const portal = async () => {
        setBusy('portal');
        setMessage(null);
        try {
            const { portalUrl } = await openPortal();
            window.location.assign(portalUrl);
        } catch (err) {
            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Could not open the billing portal.' });
            setBusy(null);
        }
    };

    const openTeam = () => {
        if (onOpenSection) onOpenSection('team');
        else onViewChange?.('settings');
    };

    if (!status && loading) {
        return <div className="settings-empty"><Loader2 size={16} className="animate-spin inline mr-2" />Loading billing…</div>;
    }
    if (!status) {
        return (
            <div className="billing">
                <Header onRefresh={refresh} refreshing={loading} />
                <div className="settings-empty">
                    {error ? error : `Billing isn't set up for this workspace. Nothing to pay here — if that seems wrong, email ${SUPPORT_EMAIL}.`}
                </div>
                <BillingPolicyLinks />
            </div>
        );
    }

    const c = status.credits;
    const totalPool = Math.max(c.availableMicrocredits + c.reservedMicrocredits, c.includedMonthlyMicrocredits, 1);
    const pct = (n: number) => `${Math.max(0, Math.min(100, (n / totalPool) * 100))}%`;
    const activeText = sub === 'active' ? activeLine(status) : '';

    return (
        <div className="billing">
            <Header onRefresh={refresh} refreshing={loading} />

            {shownMessage && (
                <div className={`sync-message sync-message--${shownMessage.tone} flex items-start gap-2`} role="status">
                    <span className="flex-1">{shownMessage.text}</span>
                    <button type="button" onClick={clearMessage} className="opacity-60 hover:opacity-100" aria-label="Dismiss"><X size={14} /></button>
                </div>
            )}

            {/* ─── Plan ─── */}
            <section className="sync-panel billing-plan">
                <div className="sync-panel-head">
                    <h4 className="sync-panel-title">Plan</h4>
                    <span className="sync-status" style={{ color: STATUS_COLOR[status.subscriptionStatus] }}>
                        {status.subscriptionStatus === 'active' ? <CheckCircle2 size={14} /> : status.subscriptionStatus === 'trialing' ? null : <AlertTriangle size={14} />}
                        {STATUS_LABEL[status.subscriptionStatus]}
                    </span>
                    {status.cancelAtPeriodEnd && <span className="sync-tag sync-tag--error">cancels {fmtDay(status.currentPeriodEnd)}</span>}
                </div>
                <div className="billing-plan-body">
                    <div className="billing-plan-main">
                        <p className="billing-plan-name">{planLabel(status)}</p>
                        <p className="billing-plan-meta">
                            {sub === 'trialing' && status.trialDaysLeft !== null && (
                                <>
                                    <b className="tabular-nums">{status.trialDaysLeft} day{status.trialDaysLeft === 1 ? '' : 's'} left</b> · ends {fmtDate(status.trialEndsAt)} · no card on file
                                </>
                            )}
                            {sub === 'trial_expired' && <>Your trial ended {fmtDate(status.trialEndsAt)}. Everything is preserved in read-only mode; activating restores edits immediately.</>}
                            {activeText}
                            {sub === 'past_due' && <>The last payment failed. Update your card to keep write access — we retry automatically for {GRACE_PERIOD_DAYS} days.</>}
                            {sub === 'unpaid' && <>Payment is overdue and the workspace is read-only. Update your card to restore write access.</>}
                            {sub === 'canceled' && <>Subscription canceled. Your data is kept; reactivate any time.</>}
                            {!selfServe && <>{activeText ? ' · ' : ''}Billed outside the app. Reach out for changes to your agreement.</>}
                        </p>
                        {status.paymentMethod && (
                            <p className="billing-plan-pm">
                                <CreditCard size={13} />
                                {status.paymentMethod.type === 'ach' ? 'Bank account' : status.paymentMethod.brand ?? 'Card'}
                                {status.paymentMethod.last4 && <> ···· {status.paymentMethod.last4}</>}
                                {status.paymentMethod.expMonth && status.paymentMethod.expYear && <span className="sync-muted"> exp {String(status.paymentMethod.expMonth).padStart(2, '0')}/{String(status.paymentMethod.expYear).slice(-2)}</span>}
                            </p>
                        )}
                    </div>

                    {canManage && selfServe && (
                        <div className="billing-plan-actions">
                            {needsActivation && (
                                <div className="billing-activate">
                                    <div className="billing-activate-row">
                                        <label className="billing-field">
                                            <span>Billing</span>
                                            <select value={planChoice} onChange={(e) => setPlanChoice(e.target.value as PlanChoice)}>
                                                <option value="workspace_monthly">Monthly · {fmtUsd(PLANS.workspace_monthly.priceCents)}/mo</option>
                                                <option value="workspace_annual">Annual · {fmtUsd(PLANS.workspace_annual.priceCents)}/yr (2 months free)</option>
                                            </select>
                                        </label>
                                        <label className="billing-field">
                                            <span>Metrc writer seats</span>
                                            <input
                                                type="number" min={0} max={METRC_SEAT.maxQuantity} value={seats}
                                                onChange={(e) => setSeats(Math.max(0, Math.min(METRC_SEAT.maxQuantity, Math.floor(Number(e.target.value) || 0))))}
                                            />
                                        </label>
                                    </div>
                                    <p className="billing-activate-total tabular-nums">
                                        {fmtUsd((planChoice === 'workspace_annual' ? PLANS.workspace_annual.priceCents / 12 : PLANS.workspace_monthly.priceCents) + seats * METRC_SEAT.priceCents)}/mo
                                        <span className="sync-muted"> · floor &amp; task users free · {formatCredits(PLANS[planChoice].includedMonthlyMicrocredits)} credits/mo included</span>
                                    </p>
                                    <button
                                        type="button" className="btn-primary text-sm px-4 py-2" onClick={() => void activate()}
                                        disabled={busy !== null || !status.checkoutAvailable}
                                        title={status.checkoutAvailable ? undefined : 'Checkout is not configured on this deploy'}
                                    >
                                        {busy === 'checkout' ? <Loader2 size={14} className="animate-spin" /> : null}
                                        {sub === 'trialing' ? 'Activate workspace' : 'Reactivate workspace'}
                                    </button>
                                    {!status.checkoutAvailable && <p className="credit-topup-note">Checkout isn't configured on this deploy yet.</p>}
                                </div>
                            )}
                            {needsPayment && (
                                <button type="button" className="btn-primary text-sm px-4 py-2" onClick={() => void portal()} disabled={busy !== null || !status.portalAvailable}>
                                    {busy === 'portal' ? <Loader2 size={14} className="animate-spin" /> : <CreditCard size={14} />}
                                    Update payment method
                                </button>
                            )}
                            {status.portalAvailable && !needsPayment && (
                                <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={() => void portal()} disabled={busy !== null}>
                                    {busy === 'portal' ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
                                    Manage billing
                                </button>
                            )}
                        </div>
                    )}
                    {!canManage && selfServe && needsActivation && (
                        <p className="billing-plan-note">A director or admin can activate the workspace from this page.</p>
                    )}
                </div>
                {status.enforcement.shadowMode && selfServe && canManage && (
                    <p className="billing-plan-note sync-muted" data-testid="billing-shadow-note">
                        Billing preview: AI usage is metered and shown here, but nothing is paused or refused yet.
                    </p>
                )}
            </section>

            {/* ─── Credits ─── */}
            <section className="sync-panel">
                <div className="sync-panel-head">
                    <h4 className="sync-panel-title">AI credits</h4>
                    <span className="sync-panel-meta">
                        {c.nextResetAt ? `Included credits reset ${fmtDay(c.nextResetAt)}` : sub === 'trialing' ? `Trial credits expire ${fmtDay(status.trialEndsAt)}` : 'Operations never pause at zero — only AI workflows do.'}
                    </span>
                    {c.lowCredit && <span className="sync-tag sync-tag--error">low</span>}
                </div>
                <div className="billing-credits">
                    <div className="billing-credits-headline">
                        <span className="billing-credits-number tabular-nums" data-testid="credits-available">{formatCredits(c.availableMicrocredits)}</span>
                        <span className="billing-credits-unit">credits available</span>
                        <span className="sync-muted tabular-nums">≈ {fmtUsd(Math.round(microcreditsToRetailUsd(c.availableMicrocredits) * 100))} of AI work</span>
                        {c.reservedMicrocredits > 0 && <span className="sync-muted tabular-nums">· {formatCredits(c.reservedMicrocredits)} in flight</span>}
                    </div>
                    <div className="billing-bar" role="img" aria-label={`${formatCredits(c.availableMicrocredits)} of ${formatCredits(totalPool)} credits available`}>
                        {c.trialRemainingMicrocredits > 0 && <span className="billing-bar-seg billing-bar-seg--trial" style={{ width: pct(c.trialRemainingMicrocredits) }} />}
                        {c.includedRemainingMicrocredits > 0 && <span className="billing-bar-seg billing-bar-seg--included" style={{ width: pct(c.includedRemainingMicrocredits) }} />}
                        {c.purchasedRemainingMicrocredits > 0 && <span className="billing-bar-seg billing-bar-seg--purchased" style={{ width: pct(c.purchasedRemainingMicrocredits) }} />}
                    </div>
                    <div className="billing-legend tabular-nums">
                        {c.trialRemainingMicrocredits > 0 && <span><i className="billing-dot billing-dot--trial" />Trial {formatCredits(c.trialRemainingMicrocredits)}</span>}
                        <span><i className="billing-dot billing-dot--included" />Included {formatCredits(c.includedRemainingMicrocredits)} / {formatCredits(c.includedMonthlyMicrocredits)}</span>
                        <span><i className="billing-dot billing-dot--purchased" />Purchased {formatCredits(c.purchasedRemainingMicrocredits)}</span>
                    </div>

                    <UsagePanel usage={usage} error={usageError} />
                </div>
            </section>

            {/* ─── Top-up + auto-reload (directors) ─── */}
            {selfServe && (
                <section className="sync-panel">
                    <div className="sync-panel-head">
                        <h4 className="sync-panel-title">Top up</h4>
                        <span className="sync-panel-meta">One-time packs. Purchased credits roll over for 12 months.</span>
                    </div>
                    <div className="billing-topup-wrap">
                        <CreditTopUpCard
                            variant="settings"
                            canManage={canManage}
                            checkoutAvailable={status.checkoutAvailable}
                            title={canManage ? 'Buy a credit pack' : 'Credit packs'}
                            description={canManage ? 'You\'ll be sent to secure checkout and come straight back here.' : 'A director or admin can buy packs from this page.'}
                        />
                        {canManage && (
                            <AutoReloadForm
                                key={JSON.stringify(status.autoReload)}
                                config={status.autoReload}
                                hasPaymentMethod={Boolean(status.paymentMethod)}
                                onSaved={(next) => { setMessage({ tone: 'ok', text: next.enabled ? 'Auto-reload on.' : 'Auto-reload off.' }); void refresh(); }}
                            />
                        )}
                    </div>
                </section>
            )}

            {/* ─── Metrc writer seats ─── */}
            <section className="sync-panel">
                <div className="sync-panel-head">
                    <h4 className="sync-panel-title">Metrc writer seats</h4>
                    <span className="sync-panel-meta">{fmtUsd(status.metrcSeatPriceCents)}/mo per person who submits to Metrc under their own login. Reading the Metrc mirror is free for everyone.</span>
                </div>
                <div className="billing-seats">
                    <div className="billing-seats-stats tabular-nums">
                        <span><b>{status.assignedMetrcSeats}</b> assigned</span>
                        <span><b>{status.paidMetrcSeats}</b> paid</span>
                        {status.paidMetrcSeats > status.assignedMetrcSeats && <span className="sync-muted">{status.paidMetrcSeats - status.assignedMetrcSeats} open</span>}
                    </div>
                    <p className="billing-seats-note">
                        <Users size={13} /> Floor &amp; task users are always free. Writer seats are granted per person on the Team page and prorate automatically.
                    </p>
                    <button type="button" className="btn-cancel text-sm px-3 py-1.5" onClick={openTeam}>Manage writers in Team</button>
                </div>
            </section>

            {/* ─── Invoices ─── */}
            {canManage && selfServe && (
                <section className="sync-panel">
                    <div className="sync-panel-head">
                        <h4 className="sync-panel-title">Invoices</h4>
                        {status.billingEmail && <span className="sync-panel-meta">Receipts go to {status.billingEmail}</span>}
                    </div>
                    {invoices === null ? (
                        <div className="settings-empty py-6"><Loader2 size={14} className="animate-spin inline mr-2" />Loading…</div>
                    ) : invoices.length === 0 ? (
                        <div className="settings-empty py-6">No invoices yet.</div>
                    ) : (
                        <table className="sync-table">
                            <thead>
                                <tr>
                                    <th className="sync-th">Date</th>
                                    <th className="sync-th">Invoice</th>
                                    <th className="sync-th">For</th>
                                    <th className="sync-th">Status</th>
                                    <th className="sync-th sync-num">Total</th>
                                    <th className="sync-th" />
                                </tr>
                            </thead>
                            <tbody>
                                {invoices.map((inv) => (
                                    <tr key={inv.id} className="sync-row">
                                        <td className="sync-td">{fmtDate(inv.paidAt ?? inv.createdAt)}</td>
                                        <td className="sync-td sync-muted">{inv.invoiceNumber ?? '—'}</td>
                                        <td className="sync-td">{INVOICE_KIND[inv.kind]}{inv.periodStart && inv.periodEnd ? <span className="sync-muted"> · {fmtDay(inv.periodStart)} – {fmtDay(inv.periodEnd)}</span> : null}</td>
                                        <td className="sync-td"><InvoiceStatus inv={inv} /></td>
                                        <td className="sync-td sync-num tabular-nums">{inv.totalCents !== null ? fmtUsd(inv.totalCents) : '—'}</td>
                                        <td className="sync-td sync-num">
                                            {inv.hostedInvoiceUrl && (
                                                <a href={inv.hostedInvoiceUrl} target="_blank" rel="noopener noreferrer" className="billing-link">View <ExternalLink size={11} /></a>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </section>
            )}

            <BillingPolicyLinks />
        </div>
    );
};

const INVOICE_KIND: Record<BillingInvoiceDto['kind'], string> = {
    subscription: 'Workspace',
    seat_proration: 'Seat change',
    credit_topup: 'Credit pack',
    auto_reload: 'Auto-reload',
};

const INVOICE_STATUS_COLOR: Record<BillingInvoiceDto['status'], string> = {
    paid: '#3BB570', open: '#1C9EFF', draft: '#959595', failed: '#DF5B59', void: '#959595', refunded: '#E0863A',
};

const InvoiceStatus: React.FC<{ inv: BillingInvoiceDto }> = ({ inv }) => (
    <span className="sync-status" style={{ color: INVOICE_STATUS_COLOR[inv.status] }} title={inv.failureReason ?? undefined}>
        <span className="data-table-dot" style={{ background: INVOICE_STATUS_COLOR[inv.status] }} />
        {inv.status}
    </span>
);

const Header: React.FC<{ onRefresh: () => void; refreshing: boolean }> = ({ onRefresh, refreshing }) => (
    <div className="settings-section-header">
        <div>
            <h3 className="settings-section-title">Billing</h3>
            <p className="settings-section-desc">Your plan, AI credits, Metrc writer seats and invoices.</p>
        </div>
        <button onClick={onRefresh} className="btn-cancel text-sm px-3 py-1.5" disabled={refreshing} title="Refresh">
            <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />
        </button>
    </div>
);

const UsagePanel: React.FC<{ usage: CreditUsageResponse | null; error: string | null }> = ({ usage, error }) => {
    const rows = useMemo(() => {
        if (!usage) return [];
        return [...usage.byWorkflow].sort((a, b) => b.microcredits - a.microcredits);
    }, [usage]);
    if (error) return <p className="billing-usage-empty">Usage breakdown unavailable: {error}</p>;
    if (!usage) return null;
    if (usage.totalMicrocredits <= 0 || rows.length === 0) {
        return <p className="billing-usage-empty">No AI usage this period yet.</p>;
    }
    const max = rows[0].microcredits || 1;
    return (
        <div className="billing-usage">
            <div className="billing-usage-head">
                <span className="sync-panel-title">This period</span>
                <span className="sync-panel-meta tabular-nums">{formatCredits(usage.totalMicrocredits)} credits · {fmtDay(usage.periodStart)} – {fmtDay(usage.periodEnd)}</span>
            </div>
            <ul className="billing-usage-list">
                {rows.map((r) => (
                    <li key={r.workflow} className="billing-usage-row">
                        <span className="billing-usage-label">{WORKFLOW_LABEL[r.workflow] ?? r.workflow}</span>
                        <span className="billing-usage-track"><span className="billing-usage-fill" style={{ width: `${(r.microcredits / max) * 100}%` }} /></span>
                        <span className="billing-usage-value tabular-nums">{formatCredits(r.microcredits)}<span className="sync-muted"> · {r.calls} call{r.calls === 1 ? '' : 's'}</span></span>
                    </li>
                ))}
            </ul>
            {usage.byUser.length > 1 && (
                <p className="billing-usage-users">
                    By person: {usage.byUser.slice(0, 5).map((u) => `${u.userName ?? 'System'} ${formatCredits(u.microcredits)}`).join(' · ')}
                </p>
            )}
        </div>
    );
};

const AutoReloadForm: React.FC<{ config: AutoReloadConfig; hasPaymentMethod: boolean; onSaved: (next: AutoReloadConfig) => void }> = ({ config, hasPaymentMethod, onSaved }) => {
    const [enabled, setEnabled] = useState(config.enabled);
    const [thresholdCredits, setThresholdCredits] = useState(String((config.thresholdMicrocredits ?? 200_000) / 1000));
    const [packCode, setPackCode] = useState<CreditPackCode>(config.packCode ?? 'pack_25');
    const [capDollars, setCapDollars] = useState(String((config.monthlyCapCents ?? 10000) / 100));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const packPrice = CREDIT_PACKS[packCode].priceCents;
    const capCents = Math.round((Number(capDollars) || 0) * 100);
    const capTooLow = enabled && capCents < packPrice;
    const dirty = enabled !== config.enabled
        || Math.round((Number(thresholdCredits) || 0) * 1000) !== (config.thresholdMicrocredits ?? 200_000)
        || packCode !== (config.packCode ?? 'pack_25')
        || capCents !== (config.monthlyCapCents ?? 10000);

    const save = async () => {
        setSaving(true);
        setError(null);
        try {
            const next = await updateAutoReload({
                enabled,
                thresholdMicrocredits: Math.max(0, Math.round((Number(thresholdCredits) || 0) * 1000)),
                packCode,
                monthlyCapCents: capCents,
            });
            onSaved(next);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="billing-autoreload">
            <label className="billing-autoreload-toggle">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={!hasPaymentMethod && !config.enabled} />
                <span>
                    <b>Auto-reload</b>
                    <span className="sync-muted"> — buy a pack automatically when the balance runs low, up to a monthly cap.</span>
                    {!hasPaymentMethod && !config.enabled && <span className="billing-autoreload-warn"> Needs a payment method on file.</span>}
                </span>
            </label>
            <div className={`billing-autoreload-fields ${enabled ? '' : 'billing-autoreload-fields--off'}`}>
                <label className="billing-field">
                    <span>When below</span>
                    <span className="billing-field-suffix">
                        <input type="number" min={0} step={50} value={thresholdCredits} onChange={(e) => setThresholdCredits(e.target.value)} disabled={!enabled} />
                        <em>credits</em>
                    </span>
                </label>
                <label className="billing-field">
                    <span>Buy</span>
                    <select value={packCode} onChange={(e) => setPackCode(e.target.value as CreditPackCode)} disabled={!enabled}>
                        {PACK_ORDER.map((code) => (
                            <option key={code} value={code}>{fmtUsd(CREDIT_PACKS[code].priceCents)} · {formatCredits(CREDIT_PACKS[code].microcredits)} credits</option>
                        ))}
                    </select>
                </label>
                <label className="billing-field">
                    <span>Monthly cap</span>
                    <span className="billing-field-suffix">
                        <em>$</em>
                        <input type="number" min={0} step={25} value={capDollars} onChange={(e) => setCapDollars(e.target.value)} disabled={!enabled} />
                    </span>
                </label>
            </div>
            {capTooLow && <p className="credit-topup-error">The cap must cover at least one pack ({fmtUsd(packPrice)}).</p>}
            {error && <p className="credit-topup-error">{error}</p>}
            {config.enabled && config.spentThisPeriodCents > 0 && (
                <p className="credit-topup-note tabular-nums">{fmtUsd(config.spentThisPeriodCents)} auto-reloaded this period{config.monthlyCapCents ? ` of a ${fmtUsd(config.monthlyCapCents)} cap` : ''}.</p>
            )}
            <div className="flex justify-end">
                <button type="button" className="btn-primary text-sm px-4 py-1.5" onClick={() => void save()} disabled={!dirty || saving || capTooLow}>
                    {saving ? <Loader2 size={14} className="animate-spin" /> : null} Save auto-reload
                </button>
            </div>
        </div>
    );
};
