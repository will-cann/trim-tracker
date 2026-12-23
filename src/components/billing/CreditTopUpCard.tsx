import React, { useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { CREDIT_PACKS, formatCredits, type CreditPackCode } from '../../../shared/billing/plans';
import { startCheckout } from '../../services/billingApi';

/**
 * The three credit packs as buy buttons. Directors check out straight from
 * here (Stripe Checkout, one-time price); everyone else is told to ask one.
 * Rendered inline in chat on a 402 `INSUFFICIENT_CREDITS` and inside
 * Settings → Billing.
 */

export const PACK_ORDER: readonly CreditPackCode[] = ['pack_25', 'pack_100', 'pack_250'];

export const fmtUsd = (cents: number): string =>
    (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });

interface Props {
    /** Caller is director/admin — can buy. */
    canManage: boolean;
    /** Checkout is possible on this deploy (provider configured). */
    checkoutAvailable?: boolean;
    /** Credits left, for the headline. */
    availableMicrocredits?: number;
    /** What the user was trying to do, e.g. "Parsing that invoice". */
    title?: string;
    description?: string;
    /** Open Settings → Billing (used by the non-director CTA and the "see usage" link). */
    onOpenBilling?: () => void;
    onDismiss?: () => void;
    /** Settings variant drops the card chrome and the dismiss button. */
    variant?: 'inline' | 'settings';
    /** Test seam / override for the checkout call. */
    checkout?: typeof startCheckout;
}

export const CreditTopUpCard: React.FC<Props> = ({
    canManage, checkoutAvailable = true, availableMicrocredits, title, description,
    onOpenBilling, onDismiss, variant = 'inline', checkout = startCheckout,
}) => {
    const [buying, setBuying] = useState<CreditPackCode | null>(null);
    const [error, setError] = useState<string | null>(null);

    const buy = async (packCode: CreditPackCode) => {
        setBuying(packCode);
        setError(null);
        try {
            const { checkoutUrl } = await checkout({ kind: 'credit_pack', packCode, successPath: '/settings?section=billing&billing=success' });
            window.location.assign(checkoutUrl);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not start checkout.');
            setBuying(null);
        }
    };

    const headline = title ?? (availableMicrocredits !== undefined && availableMicrocredits <= 0
        ? 'Out of AI credits'
        : 'Running low on AI credits');
    const sub = description ?? (canManage
        ? 'Top up to keep chat, document parsing and voice running. Everything else in the workspace keeps working regardless.'
        : 'Ask a director to top up in Settings → Billing. Everything else in the workspace keeps working regardless.');

    return (
        <div className={`credit-topup ${variant === 'inline' ? 'credit-topup--inline' : 'credit-topup--settings'}`} role="region" aria-label="AI credit top-up">
            <div className="credit-topup-head">
                <Sparkles size={16} className="credit-topup-icon" />
                <div className="flex-1 min-w-0">
                    <p className="credit-topup-title">{headline}</p>
                    <p className="credit-topup-sub">
                        {availableMicrocredits !== undefined && <span className="tabular-nums font-semibold">{formatCredits(Math.max(0, availableMicrocredits))} left · </span>}
                        {sub}
                    </p>
                </div>
                {onDismiss && (
                    <button type="button" onClick={onDismiss} className="credit-topup-dismiss" aria-label="Dismiss">
                        <X size={14} />
                    </button>
                )}
            </div>

            {canManage ? (
                <>
                    <div className="credit-topup-packs">
                        {PACK_ORDER.map((code) => {
                            const pack = CREDIT_PACKS[code];
                            const credits = pack.microcredits / 1000;
                            const bonus = Math.round((credits / (pack.priceCents / 100) / 100 - 1) * 100);
                            return (
                                <button
                                    key={code}
                                    type="button"
                                    className={`credit-pack ${code === 'pack_100' ? 'credit-pack--featured' : ''}`}
                                    disabled={buying !== null || !checkoutAvailable}
                                    onClick={() => void buy(code)}
                                    aria-label={`Buy ${formatCredits(pack.microcredits)} credits for ${fmtUsd(pack.priceCents)}`}
                                    title={checkoutAvailable ? undefined : 'Checkout is not configured on this deploy'}
                                >
                                    <span className="credit-pack-price">{fmtUsd(pack.priceCents)}</span>
                                    <span className="credit-pack-credits tabular-nums">{formatCredits(pack.microcredits)} credits</span>
                                    <span className={`credit-pack-bonus ${bonus > 0 ? 'credit-pack-bonus--on' : ''}`}>{bonus > 0 ? `+${bonus}% bonus` : 'base rate'}</span>
                                    {buying === code && <Loader2 size={14} className="animate-spin credit-pack-spinner" />}
                                </button>
                            );
                        })}
                    </div>
                    {!checkoutAvailable && <p className="credit-topup-note">Checkout isn't configured on this deploy yet.</p>}
                    {error && <p className="credit-topup-error">{error}</p>}
                    <p className="credit-topup-note">Purchased credits roll over for 12 months and burn after your monthly included credits.</p>
                </>
            ) : (
                onOpenBilling && (
                    <button type="button" onClick={onOpenBilling} className="btn-new-batch text-xs px-3 py-1.5 mt-2">
                        See balance in Settings → Billing
                    </button>
                )
            )}
        </div>
    );
};
