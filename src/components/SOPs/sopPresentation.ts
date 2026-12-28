/**
 * Icons and chip text shared by the builder, reader and palette. Kept out of
 * the component files so React Fast Refresh can treat those as pure components.
 */
import {
    AlertTriangle, BookOpen, CheckSquare, ClipboardCheck, ClipboardList, Clock, FileText, FlaskConical, HardHat, Hourglass,
    Lightbulb, Megaphone, Package, ShieldAlert, Sprout, Target, User, Users, Wrench,
} from 'lucide-react';
import {
    CHECK_IN_LABELS, CULTIVATION_PHASE_LABELS,
    type CalloutTone, type SectionKind, type SopBlockType, type SopContent, type StepDetails,
} from '../../../shared/sop/schema';

export type LucideIcon = typeof Target;

export const SECTION_ICON: Record<SectionKind, LucideIcon> = {
    purpose: Target, scope: BookOpen, roles: Users, safety: HardHat, materials: Wrench, procedure: ClipboardList, records: FileText, custom: Megaphone,
};

export const BLOCK_ICON: Record<SopBlockType, LucideIcon> = { step: ClipboardList, text: FileText, checklist: CheckSquare, callout: Megaphone };

export const TONE_ICON: Record<CalloutTone, LucideIcon> = { safety: ShieldAlert, compliance: ClipboardCheck, tip: Lightbulb };

export function formatMinutes(min: number): string {
    if (min < 60) return `${min}m`;
    if (min < 60 * 24) return `${Math.round((min / 60) * 10) / 10}h`;
    return `${Math.round((min / 1440) * 10) / 10}d`;
}

export interface DetailChip { key: string; icon: LucideIcon; text: string; tone?: 'warn' }

/** What a step shows when collapsed: one chip per set detail. */
export function detailChips(d: StepDetails | undefined): DetailChip[] {
    if (!d) return [];
    const chips: DetailChip[] = [];
    if (d.estMinutes) chips.push({ key: 'estMinutes', icon: Clock, text: formatMinutes(d.estMinutes) });
    if (d.elapsedMinutes) chips.push({ key: 'elapsedMinutes', icon: Hourglass, text: `wait ${formatMinutes(d.elapsedMinutes)}` });
    if (d.role) chips.push({ key: 'role', icon: User, text: d.role });
    if (d.equipment?.length) chips.push({ key: 'equipment', icon: Wrench, text: d.equipment.length === 1 ? d.equipment[0] : `${d.equipment.length} tools` });
    if (d.supplies?.length) chips.push({ key: 'supplies', icon: Package, text: d.supplies.length === 1 ? d.supplies[0] : `${d.supplies.length} supplies` });
    if (d.ppe?.length) chips.push({ key: 'ppe', icon: HardHat, text: 'PPE' });
    if (d.checkIn) chips.push({ key: 'checkIn', icon: ClipboardCheck, text: CHECK_IN_LABELS[d.checkIn] });
    if (d.cultivation) chips.push({ key: 'cultivation', icon: Sprout, text: `${CULTIVATION_PHASE_LABELS[d.cultivation.phase]} wk ${d.cultivation.week}` });
    if (d.extraction) chips.push({ key: 'extraction', icon: FlaskConical, text: [d.extraction.inputType, d.extraction.outputType].filter(Boolean).join(' → ') || 'material' });
    if (d.critical) chips.push({ key: 'critical', icon: AlertTriangle, text: 'critical', tone: 'warn' });
    return chips;
}

/** Number of the first step in each section, so numbering runs across the whole document. */
export function stepOffsets(content: SopContent): number[] {
    const offsets: number[] = [];
    let count = 0;
    for (const s of content.sections) {
        offsets.push(count);
        count += s.blocks.filter(b => b.type === 'step').length;
    }
    return offsets;
}

export const PALETTE_ID = (type: SopBlockType): string => `palette:${type}`;
