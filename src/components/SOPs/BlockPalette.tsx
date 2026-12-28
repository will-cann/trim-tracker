import React, { useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { ChevronDown, Sparkles } from 'lucide-react';
import { SECTION_KINDS, SECTION_KIND_LABELS, SOP_BLOCK_LABELS, SOP_BLOCK_TYPES, type SectionKind, type SopBlockType } from '../../../shared/sop/schema';
import { BLOCK_ICON, PALETTE_ID, SECTION_ICON } from './sopPresentation';

const BLOCK_HINT: Record<SopBlockType, string> = {
    step: 'One action, in order',
    text: 'A paragraph',
    checklist: 'Things to have or tick off',
    callout: 'Safety, compliance or a tip',
};

interface Props {
    onAddBlock: (type: SopBlockType) => void;
    onAddSection: (kind: SectionKind) => void;
    /** Section kinds already in the document (named kinds are offered once). */
    presentKinds: ReadonlySet<SectionKind>;
    onAskAi?: () => void;
    compact?: boolean;
}

/**
 * Left rail: drag a block onto the canvas, or tap it to append to the current
 * section. Sections are tap-to-add. On phones the same list renders as a
 * horizontal strip (`compact`).
 */
export const BlockPalette: React.FC<Props> = ({ onAddBlock, onAddSection, presentKinds, onAskAi, compact }) => {
    const [showSections, setShowSections] = useState(!compact);
    const sectionChoices = SECTION_KINDS.filter(k => k === 'custom' || !presentKinds.has(k));
    return (
        <aside className={`sopb-palette ${compact ? 'sopb-palette--compact' : ''}`} aria-label="Blocks">
            <div className="sopb-palette-label">Blocks</div>
            <div className="sopb-palette-items">
                {SOP_BLOCK_TYPES.map(t => <PaletteItem key={t} type={t} onClick={() => onAddBlock(t)} compact={compact} />)}
            </div>

            <button type="button" className="sopb-palette-label sopb-palette-toggle" onClick={() => setShowSections(v => !v)} aria-expanded={showSections}>
                Sections <ChevronDown size={12} style={{ transform: showSections ? 'rotate(180deg)' : undefined }} />
            </button>
            {showSections && (
                <div className="sopb-palette-items">
                    {sectionChoices.map(k => {
                        const Icon = SECTION_ICON[k];
                        return (
                            <button key={k} type="button" className="sopb-palette-item sopb-palette-item--section" onClick={() => onAddSection(k)}>
                                <Icon size={14} /> <span>{SECTION_KIND_LABELS[k]}</span>
                            </button>
                        );
                    })}
                </div>
            )}

            {onAskAi && (
                <button type="button" className="sopb-palette-ai" onClick={onAskAi}>
                    <Sparkles size={14} /> Tidy up with AI
                </button>
            )}
        </aside>
    );
};

const PaletteItem: React.FC<{ type: SopBlockType; onClick: () => void; compact?: boolean }> = ({ type, onClick, compact }) => {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: PALETTE_ID(type), data: { type: 'palette', blockType: type } });
    const Icon = BLOCK_ICON[type];
    return (
        <button
            ref={setNodeRef}
            type="button"
            className={`sopb-palette-item ${isDragging ? 'sopb-palette-item--dragging' : ''}`}
            onClick={onClick}
            title={compact ? BLOCK_HINT[type] : 'Drag onto the page, or tap to add'}
            {...attributes}
            {...listeners}
        >
            <Icon size={15} />
            <span className="sopb-palette-item-text">
                <span>{SOP_BLOCK_LABELS[type]}</span>
                {!compact && <small>{BLOCK_HINT[type]}</small>}
            </span>
        </button>
    );
};
