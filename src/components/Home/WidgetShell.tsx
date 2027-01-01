import React from 'react';
import { ArrowRight, ChevronRight, GripVertical, X } from 'lucide-react';
import type { HomeWidgetSize } from '../../../shared/workspace';

export interface WidgetShellProps {
    title: string;
    size: HomeWidgetSize;
    /** Header click: open the source view. */
    onOpen: () => void;
    /** The one button. Null hides it (error state with nothing to act on). */
    action: { label: string; onClick: () => void } | null;
    /** Body text above the button in the empty state; null for a normal body. */
    notice?: React.ReactNode;
    edit?: boolean;
    onRemove?: () => void;
    /** Keyboard reorder from the drag handle. */
    onHandleKeyDown?: (e: React.KeyboardEvent) => void;
    onHandlePointerDown?: (e: React.PointerEvent) => void;
    dragging?: boolean;
    position?: { index: number; count: number };
    className?: string;
    children?: React.ReactNode;
}

/**
 * The frame every widget renders in: a title row that links to the source
 * view, one picture or number (children), one action button. Edit mode swaps
 * the chevron for a remove control and adds the drag handle.
 */
export const WidgetShell = React.forwardRef<HTMLElement, WidgetShellProps>(function WidgetShell({
    title, size, onOpen, action, notice, edit, onRemove, onHandleKeyDown, onHandlePointerDown, dragging, position, className, children,
}, ref) {
    return (
        <section
            ref={ref}
            className={`hw-widget${size === 2 ? ' is-wide' : ''}${edit ? ' is-edit' : ''}${dragging ? ' is-dragging' : ''}${className ? ` ${className}` : ''}`}
            aria-label={title}
            data-widget-title={title}
        >
            <div className="hw-widget-head">
                {edit && (
                    <button
                        type="button"
                        className="hw-handle"
                        aria-label={position ? `Move ${title}, position ${position.index + 1} of ${position.count}. Use arrow keys to reorder.` : `Move ${title}`}
                        onKeyDown={onHandleKeyDown}
                        onPointerDown={onHandlePointerDown}
                    >
                        <GripVertical size={15} aria-hidden="true" />
                    </button>
                )}
                {edit ? (
                    <span className="hw-widget-title">{title}</span>
                ) : (
                    <button type="button" className="hw-widget-link" onClick={onOpen} aria-label={`Open ${title}`}>
                        <span className="hw-widget-title">{title}</span>
                        <ChevronRight size={14} aria-hidden="true" className="hw-widget-chevron" />
                    </button>
                )}
                {edit && onRemove && (
                    <button type="button" className="hw-remove" onClick={onRemove} aria-label={`Remove ${title}`}>
                        <X size={12} strokeWidth={2.5} aria-hidden="true" />
                    </button>
                )}
            </div>
            <div className="hw-widget-body">
                {notice != null ? <p className="hw-widget-notice">{notice}</p> : children}
            </div>
            {action && (
                <button type="button" className="hw-action" onClick={action.onClick} disabled={edit} tabIndex={edit ? -1 : undefined}>
                    {action.label}
                    <ArrowRight size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
            )}
        </section>
    );
});
