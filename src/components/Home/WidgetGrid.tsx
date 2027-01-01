import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import type { HomeWidgetId, HomeWidgetLayout, HomeWidgetSize } from '../../../shared/workspace';
import { Skeleton } from './charts';
import type { WidgetAction, WidgetContext, WidgetDefinition } from './types';
import { useWidgetData } from './useWidgetData';
import { WidgetShell } from './WidgetShell';
import { WIDGETS } from './widgets';

const SKELETON_FOR: Partial<Record<HomeWidgetId, 'bars' | 'grid' | 'donut' | 'rows'>> = {
    'room-health': 'grid', 'trim-throughput': 'bars', 'metrc': 'donut', 'ai-credits': 'donut',
};

interface WidgetCardProps {
    def: WidgetDefinition<unknown>;
    size: HomeWidgetSize;
    ctx: WidgetContext;
    reloadKey: string;
    edit: boolean;
    onNavigate: (action: WidgetAction) => void;
    onRemove: () => void;
    onMove: (delta: number | 'start' | 'end') => void;
    onDragStart: (e: React.PointerEvent) => void;
    dragging: boolean;
    position: { index: number; count: number };
    cardRef: (el: HTMLElement | null) => void;
}

const WidgetCard: React.FC<WidgetCardProps> = ({ def, size, ctx, reloadKey, edit, onNavigate, onRemove, onMove, onDragStart, dragging, position, cardRef }) => {
    const [retry, setRetry] = useState(0);
    const state = useWidgetData(def, ctx, `${reloadKey}:${retry}`);
    const open = () => onNavigate({ label: def.title, ...def.to } as WidgetAction);

    const toButton = (a: WidgetAction | null) => a ? { label: a.label, onClick: () => onNavigate(a) } : null;
    let body: React.ReactNode = null;
    let notice: React.ReactNode | undefined;
    let action: { label: string; onClick: () => void } | null;

    if (state.status === 'loading') {
        body = <Skeleton picture={SKELETON_FOR[def.id] ?? 'rows'} />;
        action = toButton(def.action(null, ctx));
    } else if (state.status === 'error' && state.data === null) {
        notice = `Couldn't load ${def.title.toLowerCase()}.`;
        action = { label: 'Try again', onClick: () => setRetry(r => r + 1) };
    } else {
        const data = state.data as unknown;
        if (!def.hasData(data)) {
            notice = def.emptyText;
        } else {
            body = <def.Render data={data} ctx={ctx} />;
        }
        action = toButton(def.action(data, ctx));
    }

    const onHandleKeyDown = (e: React.KeyboardEvent) => {
        const map: Record<string, number | 'start' | 'end'> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1, Home: 'start', End: 'end' };
        const delta = map[e.key];
        if (delta === undefined) return;
        e.preventDefault();
        onMove(delta);
    };

    return (
        <WidgetShell
            ref={cardRef}
            title={def.title}
            size={size}
            onOpen={open}
            action={action}
            notice={notice}
            edit={edit}
            onRemove={onRemove}
            onHandleKeyDown={onHandleKeyDown}
            onHandlePointerDown={onDragStart}
            dragging={dragging}
            position={position}
            className={state.status === 'loading' ? 'is-loading' : undefined}
        >
            {body}
        </WidgetShell>
    );
};

export interface WidgetGridProps {
    layout: HomeWidgetLayout;
    ctx: WidgetContext;
    reloadKey: string;
    edit: boolean;
    onNavigate: (action: WidgetAction) => void;
    onMove: (from: number, to: number) => void;
    onRemove: (id: HomeWidgetId) => void;
    onAdd: () => void;
}

/**
 * Three columns (two under 1200px or while customizing, one on a phone).
 * Customizing adds pointer drag from the ⋮⋮ handle plus arrow keys, with no
 * drag library: the pointer is captured on the handle and the card under it
 * decides the new slot.
 */
export const WidgetGrid: React.FC<WidgetGridProps> = ({ layout, ctx, reloadKey, edit, onNavigate, onMove, onRemove, onAdd }) => {
    const cards = useRef(new Map<HomeWidgetId, HTMLElement>());
    const [dragId, setDragId] = useState<HomeWidgetId | null>(null);
    const [announcement, setAnnouncement] = useState('');
    const layoutRef = useRef(layout);
    useEffect(() => { layoutRef.current = layout; }, [layout]);

    const indexOf = useCallback((id: HomeWidgetId) => layoutRef.current.findIndex(w => w.id === id), []);

    const announce = useCallback((id: HomeWidgetId, to: number) => {
        setAnnouncement(`${WIDGETS[id].title} moved to position ${to + 1} of ${layoutRef.current.length}.`);
    }, []);

    const moveBy = useCallback((id: HomeWidgetId, delta: number | 'start' | 'end') => {
        const from = indexOf(id);
        if (from < 0) return;
        const last = layoutRef.current.length - 1;
        const to = delta === 'start' ? 0 : delta === 'end' ? last : Math.max(0, Math.min(last, from + delta));
        if (to === from) return;
        onMove(from, to);
        announce(id, to);
    }, [indexOf, onMove, announce]);

    const startDrag = useCallback((id: HomeWidgetId) => (e: React.PointerEvent) => {
        if (!edit || e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        const handle = e.currentTarget as HTMLElement;
        handle.setPointerCapture(e.pointerId);
        setDragId(id);
        let lastOver: HomeWidgetId | null = null;

        const over = (x: number, y: number): HomeWidgetId | null => {
            for (const [otherId, el] of cards.current) {
                if (otherId === id) continue;
                const r = el.getBoundingClientRect();
                if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return otherId;
            }
            return null;
        };
        const onMovePointer = (ev: PointerEvent) => {
            const target = over(ev.clientX, ev.clientY);
            if (!target || target === lastOver) return;
            lastOver = target;
            const from = indexOf(id);
            const to = indexOf(target);
            if (from >= 0 && to >= 0 && from !== to) { onMove(from, to); announce(id, to); }
        };
        const finish = () => {
            handle.removeEventListener('pointermove', onMovePointer);
            handle.removeEventListener('pointerup', finish);
            handle.removeEventListener('pointercancel', finish);
            try { handle.releasePointerCapture(e.pointerId); } catch { /* already released */ }
            setDragId(null);
        };
        handle.addEventListener('pointermove', onMovePointer);
        handle.addEventListener('pointerup', finish);
        handle.addEventListener('pointercancel', finish);
    }, [edit, indexOf, onMove, announce]);

    const activeDrag = edit ? dragId : null;

    return (
        <div className={`hw-grid${edit ? ' is-edit' : ''}`} role={edit ? 'list' : undefined}>
            {layout.map((w, index) => {
                const def = WIDGETS[w.id];
                if (!def) return null;
                return (
                    <WidgetCard
                        key={w.id}
                        def={def}
                        size={w.size}
                        ctx={ctx}
                        reloadKey={reloadKey}
                        edit={edit}
                        onNavigate={onNavigate}
                        onRemove={() => onRemove(w.id)}
                        onMove={delta => moveBy(w.id, delta)}
                        onDragStart={startDrag(w.id)}
                        dragging={activeDrag === w.id}
                        position={{ index, count: layout.length }}
                        cardRef={el => { if (el) cards.current.set(w.id, el); else cards.current.delete(w.id); }}
                    />
                );
            })}
            {edit && (
                <button type="button" className="hw-add-tile" onClick={onAdd}>
                    <Plus size={14} aria-hidden="true" /> Add widget
                </button>
            )}
            <span className="sr-only" aria-live="polite">{announcement}</span>
        </div>
    );
};
