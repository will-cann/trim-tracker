import React, { useCallback, useMemo, useState } from 'react';
import {
    DndContext, DragOverlay, KeyboardSensor, MouseSensor, TouchSensor, closestCorners, pointerWithin,
    useDroppable, useSensor, useSensors,
    type CollisionDetection, type DragEndEvent, type DragStartEvent, type UniqueIdentifier,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Megaphone, Plus, Trash2 } from 'lucide-react';
import {
    SECTION_KIND_HINTS, SOP_BLOCK_LABELS,
    type SectionKind, type SopBlock, type SopBlockType, type SopContent, type SopSection,
} from '../../../shared/sop/schema';
import { CalloutCard, ChecklistCard, Grip, StepCard, TextCard, type DragHandle } from './SopBlocks';
import { findBlock, type SopDocumentApi } from './useSopDocument';
import { BLOCK_ICON, SECTION_ICON, stepOffsets } from './sopPresentation';

export type DragData =
    | { type: 'section' }
    | { type: 'block'; sectionId: string }
    | { type: 'section-drop'; sectionId: string }
    | { type: 'palette'; blockType: SopBlockType };

const dataOf = (x: { data: { current?: unknown } } | null | undefined): DragData | null => (x?.data.current as DragData | undefined) ?? null;

/** Pointer position first (nested lists), closest corners when the pointer is outside every droppable. */
const collision: CollisionDetection = args => {
    const within = pointerWithin(args);
    return within.length ? within : closestCorners(args);
};

export interface CanvasProps {
    content: SopContent;
    api: SopDocumentApi;
    department: string | null;
    selectedId: string | null;
    onSelect: (id: string | null) => void;
    /** Block to autofocus once, right after it was added. */
    focusId: string | null;
    readOnly?: boolean;
    onAddBlock: (sectionId: string, type: SopBlockType, index?: number) => void;
}

/**
 * The document itself: sections (sortable) holding blocks (sortable, movable
 * between sections). Wrap it in `SopDndProvider` together with the palette so
 * palette items can be dropped in.
 */
export const SopCanvas: React.FC<CanvasProps> = ({ content, api, selectedId, onSelect, focusId, readOnly, onAddBlock }) => {
    const sectionIds = useMemo(() => content.sections.map(s => s.id), [content.sections]);
    const offsets = useMemo(() => stepOffsets(content), [content]);
    return (
        <div className="sopb-canvas" onClick={() => onSelect(null)}>
            <SortableContext items={sectionIds} strategy={verticalListSortingStrategy} disabled={readOnly}>
                {content.sections.map((section, i) => {
                    return (
                        <SectionCard
                            key={section.id}
                            section={section}
                            stepOffset={offsets[i]}
                            api={api}
                            selectedId={selectedId}
                            onSelect={onSelect}
                            focusId={focusId}
                            readOnly={readOnly}
                            onAddBlock={onAddBlock}
                        />
                    );
                })}
            </SortableContext>
            {content.sections.length === 0 && (
                <div className="sopb-empty-canvas">Add a section from the palette to get started.</div>
            )}
        </div>
    );
};

// ── Section ────────────────────────────────────────────────────────────────

interface SectionProps {
    section: SopSection;
    stepOffset: number;
    api: SopDocumentApi;
    selectedId: string | null;
    onSelect: (id: string | null) => void;
    focusId: string | null;
    readOnly?: boolean;
    onAddBlock: (sectionId: string, type: SopBlockType, index?: number) => void;
}

const SectionCard: React.FC<SectionProps> = ({ section, stepOffset, api, selectedId, onSelect, focusId, readOnly, onAddBlock }) => {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
        id: section.id, data: { type: 'section' } satisfies DragData, disabled: readOnly,
    });
    const { setNodeRef: setDropRef, isOver } = useDroppable({ id: `drop:${section.id}`, data: { type: 'section-drop', sectionId: section.id } satisfies DragData, disabled: readOnly });
    const Icon = SECTION_ICON[section.kind];
    const blockIds = useMemo(() => section.blocks.map(b => b.id), [section.blocks]);
    const defaultType: SopBlockType = section.kind === 'procedure' ? 'step' : section.kind === 'materials' ? 'checklist' : section.kind === 'safety' ? 'callout' : 'text';
    const addLabel = section.kind === 'procedure' ? (section.blocks.length ? 'What happens next?' : 'What happens first?') : `Add ${SOP_BLOCK_LABELS[defaultType].toLowerCase()}`;
    const handle: DragHandle = { ref: setActivatorNodeRef, attributes: attributes as React.HTMLAttributes<HTMLElement>, listeners };

    let stepNo = stepOffset;
    return (
        <section
            ref={setNodeRef}
            className={`sopb-section sopb-section--${section.kind} ${isDragging ? 'sopb-section--dragging' : ''}`}
            style={{ transform: CSS.Translate.toString(transform), transition }}
            onClick={e => e.stopPropagation()}
        >
            <header className="sopb-section-head">
                {!readOnly && <Grip handle={handle} label="Drag to reorder section" />}
                <Icon size={15} className="sopb-section-icon" />
                {readOnly ? (
                    <h3 className="sopb-section-title sopb-section-title--static">{section.title}</h3>
                ) : (
                    <input className="sopb-section-title" value={section.title} onChange={e => api.updateSection(section.id, { title: e.target.value })} aria-label="Section title" />
                )}
                {!readOnly && (
                    <button type="button" className="sopb-card-remove sopb-section-remove" title="Remove section" aria-label="Remove section" onClick={() => api.removeSection(section.id)}>
                        <Trash2 size={13} />
                    </button>
                )}
            </header>

            <SortableContext items={blockIds} strategy={verticalListSortingStrategy} disabled={readOnly}>
                <div className="sopb-section-body">
                    {section.blocks.map(block => {
                        const number = block.type === 'step' ? ++stepNo : 0;
                        return (
                            <SortableBlock
                                key={block.id}
                                block={block}
                                sectionId={section.id}
                                sectionKind={section.kind}
                                number={number}
                                selected={selectedId === block.id}
                                autoFocus={focusId === block.id}
                                readOnly={readOnly}
                                onSelect={() => onSelect(block.id)}
                                onChange={patch => api.updateBlock(block.id, patch)}
                                onRemove={() => { if (selectedId === block.id) onSelect(null); api.removeBlock(block.id); }}
                            />
                        );
                    })}
                    {section.blocks.length === 0 && readOnly && <p className="sopb-section-hint">Nothing here yet.</p>}
                </div>
            </SortableContext>

            {!readOnly && (
                <div ref={setDropRef} className={`sopb-section-foot ${isOver ? 'sopb-section-foot--over' : ''}`}>
                    <button type="button" className="sopb-add-inline" onClick={() => onAddBlock(section.id, defaultType)}>
                        <Plus size={14} /> {addLabel}
                    </button>
                    {section.blocks.length === 0 && <span className="sopb-section-hint">{SECTION_KIND_HINTS[section.kind]}</span>}
                </div>
            )}
        </section>
    );
};

// ── Sortable block wrapper ─────────────────────────────────────────────────

interface SortableBlockProps {
    block: SopBlock;
    sectionId: string;
    sectionKind: SectionKind;
    number: number;
    selected: boolean;
    autoFocus: boolean;
    readOnly?: boolean;
    onSelect: () => void;
    onChange: (patch: Partial<SopBlock>) => void;
    onRemove: () => void;
}

const SortableBlock: React.FC<SortableBlockProps> = ({ block, sectionId, sectionKind, number, selected, autoFocus, readOnly, onSelect, onChange, onRemove }) => {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging, isOver, active } = useSortable({
        id: block.id, data: { type: 'block', sectionId } satisfies DragData, disabled: readOnly,
    });
    const handle: DragHandle = { ref: setActivatorNodeRef, attributes: attributes as React.HTMLAttributes<HTMLElement>, listeners };
    const common = { selected, readOnly, handle, onSelect, onRemove, autoFocus };
    // Sortable siblings shift out of the way on their own; a palette drop has nothing to shift, so draw the insertion line.
    const showInsertLine = isOver && dataOf(active)?.type === 'palette';
    return (
        <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={[isDragging ? 'sopb-block--dragging' : '', showInsertLine ? 'sopb-block--insert-before' : ''].join(' ').trim() || undefined}>
            {block.type === 'step' && <StepCard block={block} number={number} onChange={onChange} {...common} />}
            {block.type === 'text' && <TextCard block={block} onChange={onChange} placeholder={SECTION_KIND_HINTS[sectionKind]} {...common} />}
            {block.type === 'checklist' && <ChecklistCard block={block} onChange={onChange} {...common} />}
            {block.type === 'callout' && <CalloutCard block={block} onChange={onChange} {...common} />}
        </div>
    );
};

// ── DnD provider (palette + canvas share one context) ──────────────────────

interface ProviderProps {
    content: SopContent;
    api: SopDocumentApi;
    onAddBlock: (sectionId: string, type: SopBlockType, index?: number) => void;
    children: React.ReactNode;
}

export const SopDndProvider: React.FC<ProviderProps> = ({ content, api, onAddBlock, children }) => {
    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
        useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    const [active, setActive] = useState<{ id: UniqueIdentifier; data: DragData } | null>(null);

    const onDragStart = useCallback((e: DragStartEvent) => {
        const data = dataOf(e.active);
        if (data) setActive({ id: e.active.id, data });
    }, []);

    const onDragEnd = useCallback((e: DragEndEvent) => {
        setActive(null);
        const a = dataOf(e.active);
        const over = e.over;
        const o = dataOf(over);
        if (!a || !over || !o) return;

        // Where does "over" land, as (sectionId, index)?
        const target = (() => {
            if (o.type === 'block') {
                const found = findBlock(content, String(over.id));
                return found ? { sectionId: found.section.id, index: found.index } : null;
            }
            if (o.type === 'section-drop') {
                const s = content.sections.find(x => x.id === o.sectionId);
                return s ? { sectionId: s.id, index: s.blocks.length } : null;
            }
            if (o.type === 'section') {
                const s = content.sections.find(x => x.id === String(over.id));
                return s ? { sectionId: s.id, index: s.blocks.length } : null;
            }
            return null;
        })();

        if (a.type === 'section') {
            const from = content.sections.findIndex(s => s.id === String(e.active.id));
            const overSectionId = o.type === 'section' ? String(over.id) : o.type === 'block' ? findBlock(content, String(over.id))?.section.id : o.type === 'section-drop' ? o.sectionId : undefined;
            const to = content.sections.findIndex(s => s.id === overSectionId);
            if (from >= 0 && to >= 0) api.moveSection(from, to);
            return;
        }
        if (!target) return;
        if (a.type === 'block') {
            if (String(e.active.id) === String(over.id)) return;
            const from = findBlock(content, String(e.active.id));
            if (!from) return;
            let index = target.index;
            // Dropping onto the end zone of the section it already lives in: last slot, not one past it.
            if (from.section.id === target.sectionId && o.type !== 'block') index = Math.max(0, target.index - 1);
            api.moveBlock(String(e.active.id), target.sectionId, index);
            return;
        }
        if (a.type === 'palette') {
            onAddBlock(target.sectionId, a.blockType, target.index);
        }
    }, [content, api, onAddBlock]);

    return (
        <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
            {children}
            <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' }}>
                {active ? <DragGhost active={active} content={content} /> : null}
            </DragOverlay>
        </DndContext>
    );
};

const DragGhost: React.FC<{ active: { id: UniqueIdentifier; data: DragData }; content: SopContent }> = ({ active, content }) => {
    if (active.data.type === 'palette') {
        const Icon = BLOCK_ICON[active.data.blockType];
        return <div className="sopb-ghost sopb-ghost--pill"><Icon size={14} /> {SOP_BLOCK_LABELS[active.data.blockType]}</div>;
    }
    if (active.data.type === 'section') {
        const s = content.sections.find(x => x.id === String(active.id));
        const Icon = s ? SECTION_ICON[s.kind] : Megaphone;
        return <div className="sopb-ghost sopb-ghost--section"><Icon size={14} /> {s?.title ?? 'Section'} <span className="sopb-ghost-count">{s?.blocks.length ?? 0} blocks</span></div>;
    }
    const found = findBlock(content, String(active.id));
    const b = found?.block;
    const label = !b ? 'Block' : b.type === 'step' ? (b.title || 'Untitled step') : b.type === 'checklist' ? (b.title || `${b.items.length} items`) : (b.text.split('\n')[0] || SOP_BLOCK_LABELS[b.type]);
    const Icon = b ? BLOCK_ICON[b.type] : Megaphone;
    return <div className="sopb-ghost"><Icon size={14} /> <span className="sopb-ghost-text">{label}</span></div>;
};
