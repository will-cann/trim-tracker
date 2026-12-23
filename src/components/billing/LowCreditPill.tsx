import React from 'react';
import { Zap } from 'lucide-react';
import { formatCredits } from '../../../shared/billing/plans';
import type { CreditBalance } from '../../../shared/billing/types';

/**
 * Small amber pill shown on the AI surfaces when `credits.lowCredit`
 * (< 20 % of the monthly allowance). Click → Settings → Billing.
 */
export const LowCreditPill: React.FC<{ credits: CreditBalance; onClick?: () => void; className?: string }> = ({ credits, onClick, className = '' }) => {
    const out = credits.availableMicrocredits <= 0;
    const label = out ? 'Out of AI credits' : `Low credits · ${formatCredits(credits.availableMicrocredits)} left`;
    const title = credits.nextResetAt
        ? `${label}. Monthly credits reset ${new Date(credits.nextResetAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.`
        : label;
    return (
        <button
            type="button"
            onClick={onClick}
            className={`low-credit-pill ${out ? 'low-credit-pill--out' : ''} ${className}`}
            title={title}
            aria-label={`${label}. Open billing.`}
        >
            <Zap size={12} strokeWidth={2.5} />
            <span>{label}</span>
        </button>
    );
};
