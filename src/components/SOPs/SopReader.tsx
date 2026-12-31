import React from 'react';
import { Square } from 'lucide-react';
import {
    CALLOUT_TONE_LABELS, SOP_DEPARTMENT_COLORS, SOP_DEPARTMENT_LABELS, SOP_GENERAL_COLOR,
    type SopContent, type SopDepartment,
} from '../../../shared/sop/schema';
import { SECTION_ICON, TONE_ICON, detailChips } from './sopPresentation';

interface Props {
    title: string;
    department: SopDepartment | null;
    content: SopContent;
    versionNo?: number | null;
    publishedAt?: string | null;
}

/**
 * The SOP as a technician reads it: big type, numbered steps, nothing to
 * click. Also what prints.
 */
export const SopReader: React.FC<Props> = ({ title, department, content, versionNo, publishedAt }) => {
    const color = department ? SOP_DEPARTMENT_COLORS[department] : SOP_GENERAL_COLOR;
    const stepNumbers = new Map<string, number>();
    content.sections.forEach(s => s.blocks.forEach(b => { if (b.type === 'step') stepNumbers.set(b.id, stepNumbers.size + 1); }));
    return (
        <article className="sopr">
            <header className="sopr-head" style={{ borderColor: color }}>
                <span className="sopr-dept" style={{ color }}>{department ? SOP_DEPARTMENT_LABELS[department] : 'Company-wide'}</span>
                <h1 className="sopr-title">{title || 'Untitled SOP'}</h1>
                {content.summary && <p className="sopr-summary">{content.summary}</p>}
                {versionNo != null && (
                    <p className="sopr-meta">Version {versionNo}{publishedAt ? ` · published ${new Date(publishedAt).toLocaleDateString()}` : ''}</p>
                )}
            </header>
            {content.sections.map(section => {
                const Icon = SECTION_ICON[section.kind];
                return (
                    <section key={section.id} className="sopr-section">
                        <h2 className="sopr-section-title"><Icon size={16} /> {section.title}</h2>
                        {section.blocks.length === 0 && <p className="sopr-muted">Nothing here yet.</p>}
                        {section.blocks.map(b => {
                            if (b.type === 'step') {
                                const step = stepNumbers.get(b.id);
                                const chips = detailChips(b.details);
                                return (
                                    <div key={b.id} className="sopr-step">
                                        <div className="sopr-step-num" style={{ background: color }}>{step}</div>
                                        <div className="sopr-step-body">
                                            <div className="sopr-step-title">{b.title || 'Untitled step'}</div>
                                            {b.instructions && <p className="sopr-step-instr">{b.instructions}</p>}
                                            {chips.length > 0 && (
                                                <div className="sopb-chips sopr-chips">
                                                    {chips.map(c => <span key={c.key} className={`sopb-chip ${c.tone === 'warn' ? 'sopb-chip--warn' : ''}`}><c.icon size={11} /> {c.text}</span>)}
                                                </div>
                                            )}
                                            <StepDetailLists details={b.details} />
                                        </div>
                                    </div>
                                );
                            }
                            if (b.type === 'text') return <p key={b.id} className="sopr-text">{b.text}</p>;
                            if (b.type === 'callout') {
                                const ToneIcon = TONE_ICON[b.tone];
                                return (
                                    <div key={b.id} className={`sopr-callout sopb-callout--${b.tone}`}>
                                        <ToneIcon size={16} />
                                        <div><strong>{CALLOUT_TONE_LABELS[b.tone]}.</strong> {b.text}</div>
                                    </div>
                                );
                            }
                            return (
                                <div key={b.id} className="sopr-checklist">
                                    {b.title && <div className="sopr-checklist-title">{b.title}</div>}
                                    <ul>{b.items.filter(i => i.text.trim()).map(i => <li key={i.id}><Square size={14} /> {i.text}</li>)}</ul>
                                </div>
                            );
                        })}
                    </section>
                );
            })}
        </article>
    );
};

const StepDetailLists: React.FC<{ details: import('../../../shared/sop/schema').StepDetails | undefined }> = ({ details }) => {
    if (!details) return null;
    const rows: Array<[string, string]> = [];
    if (details.equipment && details.equipment.length > 1) rows.push(['Equipment', details.equipment.join(', ')]);
    if (details.supplies && details.supplies.length > 1) rows.push(['Supplies', details.supplies.join(', ')]);
    if (details.ppe?.length) rows.push(['PPE', details.ppe.join(', ')]);
    if (!rows.length) return null;
    return (
        <dl className="sopr-detail-lists">
            {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
    );
};
