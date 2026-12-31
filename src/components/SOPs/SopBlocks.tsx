import React, { useEffect, useRef } from 'react';
import { CheckSquare, GripVertical, Square, Trash2, X } from 'lucide-react';
import {
    CALLOUT_TONES, CALLOUT_TONE_LABELS, newBlockId,
    type CalloutBlock, type ChecklistBlock, type SopBlock, type StepBlock, type TextBlock,
} from '../../../shared/sop/schema';
import { TONE_ICON, detailChips } from './sopPresentation';

/** Props dnd-kit's `useSortable` hands back for the grip handle. */
export interface DragHandle {
    ref: (el: HTMLElement | null) => void;
    attributes: React.HTMLAttributes<HTMLElement>;
    listeners: Record<string, unknown> | undefined;
}

export const Grip: React.FC<{ handle?: DragHandle; label?: string }> = ({ handle, label = 'Drag to move' }) => (
    <button
        type="button"
        className="sopb-grip"
        ref={handle?.ref}
        {...(handle?.attributes ?? {})}
        {...(handle?.listeners ?? {})}
        aria-label={label}
        title={label}
        tabIndex={0}
    >
        <GripVertical size={14} />
    </button>
);

/** Textarea that grows with its content. */
export const AutoTextarea: React.FC<React.TextareaHTMLAttributes<HTMLTextAreaElement>> = ({ value, className, ...rest }) => {
    const ref = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        el.style.height = '0px';
        el.style.height = `${el.scrollHeight}px`;
    }, [value]);
    return <textarea ref={ref} rows={1} value={value} className={`sopb-textarea ${className ?? ''}`} {...rest} />;
};

// ── Common card chrome ─────────────────────────────────────────────────────

interface CardProps<B extends SopBlock> {
    block: B;
    selected: boolean;
    readOnly?: boolean;
    handle?: DragHandle;
    onSelect: () => void;
    onChange: (patch: Partial<B>) => void;
    onRemove: () => void;
}

const RemoveButton: React.FC<{ onClick: () => void; label?: string }> = ({ onClick, label = 'Remove' }) => (
    <button type="button" className="sopb-card-remove" onClick={e => { e.stopPropagation(); onClick(); }} aria-label={label} title={label}>
        <Trash2 size={13} />
    </button>
);

// ── Step ───────────────────────────────────────────────────────────────────

export const StepCard: React.FC<CardProps<StepBlock> & { number: number; autoFocus?: boolean }> = ({ block, number, selected, readOnly, handle, onSelect, onChange, onRemove, autoFocus }) => {
    const chips = detailChips(block.details);
    const preview = block.instructions?.split('\n')[0] ?? '';
    return (
        <div className={`sopb-card sopb-step ${selected ? 'sopb-card--selected' : ''}`} onClick={onSelect} data-block-id={block.id}>
            {!readOnly && <Grip handle={handle} />}
            <div className="sopb-step-num" aria-hidden="true">{number}</div>
            <div className="sopb-card-main">
                <div className="sopb-step-row">
                    {readOnly ? (
                        <div className="sopb-step-title sopb-step-title--static">{block.title || 'Untitled step'}</div>
                    ) : (
                        <input
                            className="sopb-step-title"
                            value={block.title}
                            placeholder="What happens?"
                            autoFocus={autoFocus}
                            onChange={e => onChange({ title: e.target.value })}
                            onFocus={onSelect}
                            onClick={e => e.stopPropagation()}
                        />
                    )}
                    {chips.length > 0 && (
                        <div className="sopb-chips">
                            {chips.map(c => (
                                <span key={c.key} className={`sopb-chip ${c.tone === 'warn' ? 'sopb-chip--warn' : ''}`} title={c.text}>
                                    <c.icon size={11} /> {c.text}
                                </span>
                            ))}
                        </div>
                    )}
                </div>
                {preview ? (
                    <div className="sopb-step-preview">{preview}</div>
                ) : selected && !readOnly ? (
                    <div className="sopb-step-preview sopb-step-preview--ghost">Add instructions or details on the right</div>
                ) : null}
            </div>
            {!readOnly && <RemoveButton onClick={onRemove} label="Remove step" />}
        </div>
    );
};

// ── Text ───────────────────────────────────────────────────────────────────

export const TextCard: React.FC<CardProps<TextBlock> & { placeholder?: string; autoFocus?: boolean }> = ({ block, selected, readOnly, handle, onSelect, onChange, onRemove, placeholder, autoFocus }) => (
    <div className={`sopb-card sopb-text ${selected ? 'sopb-card--selected' : ''}`} onClick={onSelect}>
        {!readOnly && <Grip handle={handle} />}
        <div className="sopb-card-main">
            {readOnly ? (
                <p className="sopb-text-static">{block.text}</p>
            ) : (
                <AutoTextarea
                    value={block.text}
                    placeholder={placeholder ?? 'Write something…'}
                    autoFocus={autoFocus}
                    onChange={e => onChange({ text: e.target.value })}
                    onFocus={onSelect}
                    onClick={e => e.stopPropagation()}
                />
            )}
        </div>
        {!readOnly && <RemoveButton onClick={onRemove} label="Remove text" />}
    </div>
);

// ── Callout ────────────────────────────────────────────────────────────────

export const CalloutCard: React.FC<CardProps<CalloutBlock> & { autoFocus?: boolean }> = ({ block, selected, readOnly, handle, onSelect, onChange, onRemove, autoFocus }) => {
    const Icon = TONE_ICON[block.tone];
    return (
        <div className={`sopb-card sopb-callout sopb-callout--${block.tone} ${selected ? 'sopb-card--selected' : ''}`} onClick={onSelect}>
            {!readOnly && <Grip handle={handle} />}
            <div className="sopb-callout-icon"><Icon size={16} /></div>
            <div className="sopb-card-main">
                {!readOnly && (
                    <div className="sopb-tone-pills" onClick={e => e.stopPropagation()}>
                        {CALLOUT_TONES.map(t => (
                            <button key={t} type="button" className={`sopb-tone-pill ${block.tone === t ? `sopb-tone-pill--active sopb-tone-pill--${t}` : ''}`} onClick={() => onChange({ tone: t })}>
                                {CALLOUT_TONE_LABELS[t]}
                            </button>
                        ))}
                    </div>
                )}
                {readOnly ? (
                    <p className="sopb-text-static"><strong>{CALLOUT_TONE_LABELS[block.tone]}.</strong> {block.text}</p>
                ) : (
                    <AutoTextarea
                        value={block.text}
                        placeholder={block.tone === 'safety' ? 'What could hurt someone, and how to avoid it' : block.tone === 'compliance' ? 'What the rules require here' : 'A tip worth knowing'}
                        autoFocus={autoFocus}
                        onChange={e => onChange({ text: e.target.value })}
                        onFocus={onSelect}
                        onClick={e => e.stopPropagation()}
                    />
                )}
            </div>
            {!readOnly && <RemoveButton onClick={onRemove} label="Remove callout" />}
        </div>
    );
};

// ── Checklist ──────────────────────────────────────────────────────────────

export const ChecklistCard: React.FC<CardProps<ChecklistBlock> & { autoFocus?: boolean }> = ({ block, selected, readOnly, handle, onSelect, onChange, onRemove, autoFocus }) => {
    const focusItem = useRef<string | null>(null);

    useEffect(() => {
        if (!focusItem.current) return;
        const el = document.querySelector<HTMLInputElement>(`[data-item-id="${focusItem.current}"]`);
        el?.focus();
        focusItem.current = null;
    }, [block.items]);

    const setItem = (id: string, text: string) => onChange({ items: block.items.map(i => (i.id === id ? { ...i, text } : i)) });
    const insertAfter = (index: number) => {
        const item = { id: newBlockId('i'), text: '' };
        const items = block.items.slice();
        items.splice(index + 1, 0, item);
        focusItem.current = item.id;
        onChange({ items });
    };
    const removeItem = (index: number) => {
        if (block.items.length === 1) { onChange({ items: [{ ...block.items[0], text: '' }] }); return; }
        const items = block.items.filter((_, i) => i !== index);
        focusItem.current = items[Math.max(0, index - 1)]?.id ?? null;
        onChange({ items });
    };

    return (
        <div className={`sopb-card sopb-checklist ${selected ? 'sopb-card--selected' : ''}`} onClick={onSelect}>
            {!readOnly && <Grip handle={handle} />}
            <div className="sopb-checklist-icon"><CheckSquare size={16} /></div>
            <div className="sopb-card-main">
                {readOnly ? (
                    block.title ? <div className="sopb-checklist-title sopb-checklist-title--static">{block.title}</div> : null
                ) : (
                    <input
                        className="sopb-checklist-title"
                        value={block.title ?? ''}
                        placeholder="Checklist title (optional)"
                        autoFocus={autoFocus}
                        onChange={e => onChange({ title: e.target.value || undefined })}
                        onFocus={onSelect}
                        onClick={e => e.stopPropagation()}
                    />
                )}
                <ul className="sopb-checklist-items">
                    {block.items.map((item, idx) => (
                        <li key={item.id} className="sopb-checklist-item">
                            <Square size={14} className="sopb-checklist-box" />
                            {readOnly ? (
                                <span>{item.text}</span>
                            ) : (
                                <>
                                    <input
                                        data-item-id={item.id}
                                        value={item.text}
                                        placeholder="Item"
                                        onChange={e => setItem(item.id, e.target.value)}
                                        onFocus={onSelect}
                                        onClick={e => e.stopPropagation()}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter') { e.preventDefault(); insertAfter(idx); }
                                            if (e.key === 'Backspace' && item.text === '') { e.preventDefault(); removeItem(idx); }
                                        }}
                                    />
                                    <button type="button" className="sopb-item-remove" onClick={e => { e.stopPropagation(); removeItem(idx); }} aria-label="Remove item"><X size={12} /></button>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
                {!readOnly && (
                    <button type="button" className="sopb-inline-add" onClick={e => { e.stopPropagation(); insertAfter(block.items.length - 1); }}>+ Add item</button>
                )}
            </div>
            {!readOnly && <RemoveButton onClick={onRemove} label="Remove checklist" />}
        </div>
    );
};
