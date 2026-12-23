import React, { useState } from 'react';
import { AlertTriangle, Clock, Lock, X } from 'lucide-react';
import { useBilling, isSelfServe, writesBlocked } from '../contexts/BillingContext';
import { TRIAL_MICROCREDITS, formatCredits } from '../../shared/billing/plans';
import type { BillingErrorBody, BillingStatus } from '../../shared/billing/types';

/**
 * Persistent, non-blocking bar above the main view for self-serve accounts:
 *   trialing      → "11 days left · 380/500 AI credits · Activate workspace"
 *   past_due      → payment failed, update card (grace period)
 *   trial_expired → trial ended, read-only until activated
 *   unpaid/canceled → read-only until reactivated
 * Adds a read-only notice whenever enforcement has switched writes off.
 * Grandfathered / enterprise / internal accounts never see it.
 */

const DISMISS_KEY = 'neurocann.trialBanner.dismissedOn';
const today = () => new Date().toISOString().slice(0, 10);

const readDismissed = (): boolean => {
    try { return localStorage.getItem(DISMISS_KEY) === today(); } catch { return false; }
};

export type TrialBannerTone = 'trial' | 'warn' | 'block';

export interface TrialBannerModel {
    tone: TrialBannerTone;
    icon: 'clock' | 'alert' | 'lock';
    text: string;
    detail: string | null;
    cta: string | null;
    dismissible: boolean;
    readOnly: boolean;
}

/**
 * Pure: which bar to show, or `null` for none. Exported for tests.
 *
 * A workspace-level 402 (`TRIAL_EXPIRED`, `SUBSCRIPTION_INACTIVE`,
 * `PAYMENT_METHOD_REQUIRED`) from any endpoint — including streaming chat —
 * wins over a possibly stale status snapshot so the bar flips the moment the
 * server starts refusing. Credit-only refusals are handled by the top-up card.
 */
export function trialBannerModel(status: BillingStatus | null, billingError: BillingErrorBody | null = null): TrialBannerModel | null {
    if (!status || !isSelfServe(status)) return null;
    const readOnly = writesBlocked(status);
    const c = status.credits;

    if (billingError) {
        const refusedStatus = billingError.billing?.subscriptionStatus ?? status.subscriptionStatus;
        switch (billingError.code) {
            case 'TRIAL_EXPIRED':
                return {
                    tone: 'block', icon: 'lock',
                    text: 'Your free trial has ended.',
                    detail: billingError.error || 'Activate to keep editing; your data is safe in read-only mode.',
                    cta: 'Activate workspace', dismissible: false, readOnly: true,
                };
            case 'SUBSCRIPTION_INACTIVE':
                return {
                    tone: 'block', icon: 'lock',
                    text: refusedStatus === 'past_due' || refusedStatus === 'unpaid' ? 'Payment is overdue and the workspace is read-only.' : 'Your subscription is inactive.',
                    detail: billingError.error || 'Reactivate to restore write access.',
                    cta: refusedStatus === 'past_due' || refusedStatus === 'unpaid' ? 'Update payment method' : 'Reactivate workspace',
                    dismissible: false, readOnly: true,
                };
            case 'PAYMENT_METHOD_REQUIRED':
                return {
                    tone: 'warn', icon: 'alert',
                    text: 'A payment method is required for that.',
                    detail: billingError.error || null,
                    cta: 'Add payment method', dismissible: false, readOnly,
                };
            default:
                break;
        }
    }

    switch (status.subscriptionStatus) {
        case 'trialing': {
            const days = status.trialDaysLeft ?? 0;
            const trialPool = Math.max(c.trialRemainingMicrocredits, TRIAL_MICROCREDITS);
            return {
                tone: days <= 3 ? 'warn' : 'trial',
                icon: 'clock',
                text: `${days} day${days === 1 ? '' : 's'} left · ${formatCredits(c.availableMicrocredits)}/${formatCredits(trialPool)} AI credits`,
                detail: days <= 3 ? 'Activate now so nothing pauses when the trial ends.' : null,
                cta: 'Activate workspace',
                dismissible: days > 3,
                readOnly,
            };
        }
        case 'trial_expired':
            return {
                tone: 'block', icon: 'lock',
                text: 'Your free trial has ended.',
                detail: readOnly ? 'Your data is safe in read-only mode. Activate to keep editing.' : 'Activate to keep your workspace running.',
                cta: 'Activate workspace', dismissible: false, readOnly,
            };
        case 'past_due':
            return {
                tone: 'warn', icon: 'alert',
                text: 'Your last payment didn\'t go through.',
                detail: 'Update your card to keep write access; we retry automatically.',
                cta: 'Update payment method', dismissible: false, readOnly,
            };
        case 'unpaid':
            return {
                tone: 'block', icon: 'lock',
                text: 'Payment is overdue and the workspace is read-only.',
                detail: 'Update your card to restore write access.',
                cta: 'Update payment method', dismissible: false, readOnly,
            };
        case 'canceled':
            return {
                tone: 'block', icon: 'lock',
                text: 'Your subscription is canceled.',
                detail: readOnly ? 'Everything is preserved in read-only mode.' : 'Reactivate any time.',
                cta: 'Reactivate workspace', dismissible: false, readOnly,
            };
        case 'active':
            if (!readOnly) return null;
            return {
                tone: 'block', icon: 'lock',
                text: 'This workspace is read-only right now.',
                detail: 'Check Billing for details.',
                cta: 'Open billing', dismissible: false, readOnly,
            };
        default:
            return null;
    }
}

const ICONS = { clock: Clock, alert: AlertTriangle, lock: Lock } as const;

export const TrialBanner: React.FC<{ onOpenBilling: () => void }> = ({ onOpenBilling }) => {
    const { status, billingError } = useBilling();
    const [dismissed, setDismissed] = useState(readDismissed);
    const model = trialBannerModel(status, billingError);
    if (!model) return null;
    if (model.dismissible && dismissed) return null;

    const Icon = ICONS[model.icon];
    const canAct = status?.canManage ?? false;

    const dismiss = () => {
        try { localStorage.setItem(DISMISS_KEY, today()); } catch { /* ignore */ }
        setDismissed(true);
    };

    return (
        <div className={`trial-banner trial-banner--${model.tone}`} role="status" data-testid="trial-banner">
            <Icon size={14} strokeWidth={2.5} className="trial-banner-icon" />
            <span className="trial-banner-text">{model.text}</span>
            {model.detail && <span className="trial-banner-detail">{model.detail}</span>}
            {model.readOnly && model.icon !== 'lock' && <span className="trial-banner-readonly"><Lock size={11} /> read-only</span>}
            <span className="trial-banner-spacer" />
            {model.cta && (canAct ? (
                <button type="button" className="trial-banner-cta" onClick={onOpenBilling}>{model.cta}</button>
            ) : (
                <button type="button" className="trial-banner-cta trial-banner-cta--ghost" onClick={onOpenBilling} title="Only a director or admin can change billing.">
                    Ask a director
                </button>
            ))}
            {model.dismissible && (
                <button type="button" className="trial-banner-dismiss" onClick={dismiss} aria-label="Hide for today">
                    <X size={14} />
                </button>
            )}
        </div>
    );
};
