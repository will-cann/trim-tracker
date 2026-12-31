import { useCallback, useReducer } from 'react';
import {
    newBlock, newSection,
    type SectionKind, type SopBlock, type SopBlockType, type SopContent, type SopSection,
} from '../../../shared/sop/schema';

/**
 * Local state for one SOP document while the builder has it open. Every
 * operation returns a new `SopContent` (immutable updates), so autosave can
 * diff by reference and dnd-kit re-renders only what moved.
 */

type Action =
    | { type: 'replace'; content: SopContent }
    | { type: 'summary'; summary: string }
    | { type: 'section.add'; kind: SectionKind; index?: number; id: string }
    | { type: 'section.update'; id: string; patch: Partial<Pick<SopSection, 'title' | 'kind'>> }
    | { type: 'section.remove'; id: string }
    | { type: 'section.move'; from: number; to: number }
    | { type: 'block.add'; sectionId: string; block: SopBlock; index?: number }
    | { type: 'block.update'; id: string; patch: Partial<SopBlock> }
    | { type: 'block.remove'; id: string }
    | { type: 'block.move'; id: string; toSectionId: string; toIndex: number };

function arrayMove<T>(arr: T[], from: number, to: number): T[] {
    const next = arr.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    return next;
}

export function findBlock(content: SopContent, id: string): { section: SopSection; block: SopBlock; index: number } | null {
    for (const section of content.sections) {
        const index = section.blocks.findIndex(b => b.id === id);
        if (index >= 0) return { section, block: section.blocks[index], index };
    }
    return null;
}

export function reduceSop(content: SopContent, action: Action): SopContent {
    switch (action.type) {
        case 'replace':
            return action.content;
        case 'summary': {
            const summary = action.summary.trim();
            const next = { ...content };
            if (summary) next.summary = action.summary; else delete next.summary;
            return next;
        }
        case 'section.add': {
            const section = { ...newSection(action.kind), id: action.id };
            const sections = content.sections.slice();
            sections.splice(action.index ?? sections.length, 0, section);
            return { ...content, sections };
        }
        case 'section.update':
            return { ...content, sections: content.sections.map(s => (s.id === action.id ? { ...s, ...action.patch } : s)) };
        case 'section.remove':
            return { ...content, sections: content.sections.filter(s => s.id !== action.id) };
        case 'section.move':
            if (action.from === action.to) return content;
            return { ...content, sections: arrayMove(content.sections, action.from, action.to) };
        case 'block.add':
            return {
                ...content,
                sections: content.sections.map(s => {
                    if (s.id !== action.sectionId) return s;
                    const blocks = s.blocks.slice();
                    blocks.splice(action.index ?? blocks.length, 0, action.block);
                    return { ...s, blocks };
                }),
            };
        case 'block.update':
            return {
                ...content,
                sections: content.sections.map(s => {
                    if (!s.blocks.some(b => b.id === action.id)) return s;
                    return { ...s, blocks: s.blocks.map(b => (b.id === action.id ? ({ ...b, ...action.patch } as SopBlock) : b)) };
                }),
            };
        case 'block.remove':
            return {
                ...content,
                sections: content.sections.map(s => (s.blocks.some(b => b.id === action.id) ? { ...s, blocks: s.blocks.filter(b => b.id !== action.id) } : s)),
            };
        case 'block.move': {
            const found = findBlock(content, action.id);
            if (!found) return content;
            const sameSection = found.section.id === action.toSectionId;
            if (sameSection && found.index === action.toIndex) return content;
            return {
                ...content,
                sections: content.sections.map(s => {
                    if (s.id === found.section.id && sameSection) {
                        return { ...s, blocks: arrayMove(s.blocks, found.index, action.toIndex) };
                    }
                    if (s.id === found.section.id) return { ...s, blocks: s.blocks.filter(b => b.id !== action.id) };
                    if (s.id === action.toSectionId) {
                        const blocks = s.blocks.slice();
                        blocks.splice(Math.min(action.toIndex, blocks.length), 0, found.block);
                        return { ...s, blocks };
                    }
                    return s;
                }),
            };
        }
    }
}

export function useSopDocument(initial: SopContent) {
    const [content, dispatch] = useReducer(reduceSop, initial);

    const replace = useCallback((next: SopContent) => dispatch({ type: 'replace', content: next }), []);
    const setSummary = useCallback((summary: string) => dispatch({ type: 'summary', summary }), []);
    const addSection = useCallback((kind: SectionKind, index?: number) => {
        const id = newSection(kind).id;
        dispatch({ type: 'section.add', kind, index, id });
        return id;
    }, []);
    const updateSection = useCallback((id: string, patch: Partial<Pick<SopSection, 'title' | 'kind'>>) => dispatch({ type: 'section.update', id, patch }), []);
    const removeSection = useCallback((id: string) => dispatch({ type: 'section.remove', id }), []);
    const moveSection = useCallback((from: number, to: number) => dispatch({ type: 'section.move', from, to }), []);
    const addBlock = useCallback((sectionId: string, type: SopBlockType, index?: number) => {
        const block = newBlock(type);
        dispatch({ type: 'block.add', sectionId, block, index });
        return block.id;
    }, []);
    const updateBlock = useCallback((id: string, patch: Partial<SopBlock>) => dispatch({ type: 'block.update', id, patch }), []);
    const removeBlock = useCallback((id: string) => dispatch({ type: 'block.remove', id }), []);
    const moveBlock = useCallback((id: string, toSectionId: string, toIndex: number) => dispatch({ type: 'block.move', id, toSectionId, toIndex }), []);

    return { content, replace, setSummary, addSection, updateSection, removeSection, moveSection, addBlock, updateBlock, removeBlock, moveBlock };
}

export type SopDocumentApi = ReturnType<typeof useSopDocument>;
