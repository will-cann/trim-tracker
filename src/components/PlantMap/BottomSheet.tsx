import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface BottomSheetProps {
    isOpen: boolean;
    title: React.ReactNode;
    subtitle?: React.ReactNode;
    onClose: () => void;
    /** Optional sticky footer rendered at the bottom of the sheet with safe-area padding. */
    footer?: React.ReactNode;
    /** Prevent backdrop taps from dismissing (useful while an upload/save is in flight). */
    disableBackdropClose?: boolean;
    children: React.ReactNode;
}

/**
 * Mobile bottom sheet used for Plant Map cell inspection, move planner, event
 * log, cohort sorting, and the 3-screen quick-log flow.
 */
export const BottomSheet: React.FC<BottomSheetProps> = ({
    isOpen,
    title,
    subtitle,
    onClose,
    footer,
    disableBackdropClose = false,
    children,
}) => {
    useEffect(() => {
        if (!isOpen) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !disableBackdropClose) onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [isOpen, onClose, disableBackdropClose]);

    if (!isOpen) return null;

    return (
        <div
            className="pm-sheet-backdrop"
            role="presentation"
            onClick={(e) => {
                if (!disableBackdropClose && e.target === e.currentTarget) onClose();
            }}
        >
            <div
                className="pm-sheet"
                role="dialog"
                aria-modal="true"
                aria-label={typeof title === 'string' ? title : 'Sheet'}
            >
                <div className="pm-sheet-handle-wrap" aria-hidden="true">
                    <span className="pm-sheet-handle" />
                </div>
                <div className="pm-sheet-header">
                    <div className="min-w-0 flex-1">
                        <h3 className="pm-sheet-title">{title}</h3>
                        {subtitle && <div className="pm-sheet-subtitle">{subtitle}</div>}
                    </div>
                    <button
                        type="button"
                        className="pm-sheet-close"
                        onClick={onClose}
                        disabled={disableBackdropClose}
                        aria-label="Close"
                    >
                        <X size={20} />
                    </button>
                </div>
                <div className="pm-sheet-body">
                    {children}
                </div>
                {footer && <div className="pm-sheet-footer">{footer}</div>}
            </div>
        </div>
    );
};
