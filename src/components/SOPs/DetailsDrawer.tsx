import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ClipboardCheck, Clock, FlaskConical, HardHat, Hourglass, Package, Plus, Sprout, Trash2, User, Wrench, X } from 'lucide-react';
import {
    CHECK_IN_KINDS, CHECK_IN_LABELS, CULTIVATION_PHASES, CULTIVATION_PHASE_LABELS, detailFieldsFor,
    type CheckInKind, type CultivationPhase, type DetailFieldDef, type DetailFieldKey, type SopDepartment, type StepBlock, type StepDetails,
} from '../../../shared/sop/schema';
import { AutoTextarea } from './SopBlocks';

const FIELD_ICON: Record<DetailFieldKey, typeof Clock> = {
    estMinutes: Clock, elapsedMinutes: Hourglass, role: User, equipment: Wrench, supplies: Package, ppe: HardHat,
    checkIn: ClipboardCheck, critical: AlertTriangle, cultivation: Sprout, extraction: FlaskConical,
};

const DEFAULTS: { [K in DetailFieldKey]: NonNullable<StepDetails[K]> } = {
    estMinutes: 10,
    elapsedMinutes: 60,
    role: '',
    equipment: [],
    supplies: [],
    ppe: [],
    checkIn: 'timestamp',
    critical: true,
    cultivation: { phase: 'flowering', week: 1 },
    extraction: {},
};

interface Props {
    step: StepBlock;
    department: SopDepartment | null;
    onChange: (patch: Partial<StepBlock>) => void;
    onRemove: () => void;
    onClose?: () => void;
}

/**
 * Everything about one step that is not its title: instructions and the
 * optional details. Only fields that are set are shown; the rest hide behind
 * "+ Add detail" so a simple SOP stays simple.
 */
export const DetailsDrawer: React.FC<Props> = ({ step, department, onChange, onRemove, onClose }) => {
    const details = step.details ?? {};
    const fields = detailFieldsFor(department);
    const setFields = fields.filter(f => details[f.key] !== undefined);
    const unsetFields = fields.filter(f => details[f.key] === undefined);
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!menuOpen) return;
        const close = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [menuOpen]);

    const setDetail = <K extends DetailFieldKey>(key: K, value: StepDetails[K] | undefined) => {
        const next: StepDetails = { ...details };
        if (value === undefined) delete next[key]; else next[key] = value;
        onChange({ details: Object.keys(next).length ? next : undefined });
    };
    const addDetail = (key: DetailFieldKey) => {
        setDetail(key, DEFAULTS[key] as never);
        setMenuOpen(false);
    };

    return (
        <div className="sopb-drawer">
            <div className="sopb-drawer-head">
                <span className="sopb-drawer-eyebrow">Step</span>
                {onClose && <button type="button" className="sopb-card-remove" onClick={onClose} aria-label="Close"><X size={14} /></button>}
            </div>
            <input className="sopb-drawer-title" value={step.title} placeholder="What happens?" onChange={e => onChange({ title: e.target.value })} />
            <label className="sopb-drawer-label" htmlFor={`instr-${step.id}`}>Instructions</label>
            <AutoTextarea
                id={`instr-${step.id}`}
                className="sopb-drawer-instructions"
                value={step.instructions ?? ''}
                placeholder="How to do it, in plain words. Numbers, temperatures and settings go here."
                onChange={e => onChange({ instructions: e.target.value || undefined })}
            />

            {setFields.length > 0 && (
                <div className="sopb-detail-list">
                    {setFields.map(f => (
                        <DetailRow key={f.key} field={f} details={details} onSet={setDetail} />
                    ))}
                </div>
            )}

            <div className="sopb-add-detail" ref={menuRef}>
                <button type="button" className="sopb-add-detail-btn" onClick={() => setMenuOpen(v => !v)} disabled={unsetFields.length === 0} aria-expanded={menuOpen}>
                    <Plus size={14} /> Add detail
                </button>
                {menuOpen && (
                    <div className="sopb-add-detail-menu" role="menu">
                        {unsetFields.map(f => {
                            const Icon = FIELD_ICON[f.key];
                            return (
                                <button key={f.key} type="button" role="menuitem" className="sopb-add-detail-item" onClick={() => addDetail(f.key)}>
                                    <Icon size={14} />
                                    <span><span>{f.label}</span>{f.hint && <small>{f.hint}</small>}</span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            <button type="button" className="sopb-drawer-delete" onClick={onRemove}><Trash2 size={13} /> Delete step</button>
        </div>
    );
};

// ── One detail row ─────────────────────────────────────────────────────────

const DetailRow: React.FC<{
    field: DetailFieldDef;
    details: StepDetails;
    onSet: <K extends DetailFieldKey>(key: K, value: StepDetails[K] | undefined) => void;
}> = ({ field, details, onSet }) => {
    const Icon = FIELD_ICON[field.key];
    return (
        <div className="sopb-detail-row">
            <div className="sopb-detail-row-label"><Icon size={13} /> {field.label}</div>
            <div className="sopb-detail-row-editor">
                <DetailEditor field={field} details={details} onSet={onSet} />
            </div>
            <button type="button" className="sopb-card-remove" onClick={() => onSet(field.key, undefined)} aria-label={`Remove ${field.label}`} title="Remove"><X size={13} /></button>
        </div>
    );
};

const DetailEditor: React.FC<{
    field: DetailFieldDef;
    details: StepDetails;
    onSet: <K extends DetailFieldKey>(key: K, value: StepDetails[K] | undefined) => void;
}> = ({ field, details, onSet }) => {
    switch (field.kind) {
        case 'minutes': {
            const key = field.key as 'estMinutes' | 'elapsedMinutes';
            return (
                <span className="sopb-minutes">
                    <input type="number" min={0} step={1} inputMode="numeric" value={details[key] ?? ''} onChange={e => onSet(key, Math.max(0, parseInt(e.target.value) || 0))} />
                    <span>min</span>
                </span>
            );
        }
        case 'text':
            return <input value={details.role ?? ''} placeholder="Lead trimmer, any technician…" onChange={e => onSet('role', e.target.value)} autoFocus />;
        case 'list': {
            const key = field.key as 'equipment' | 'supplies' | 'ppe';
            return <ListField value={details[key] ?? []} onChange={v => onSet(key, v)} placeholder={key === 'ppe' ? 'Gloves, goggles…' : key === 'equipment' ? 'Scale, rosin press…' : 'Sanitizer, bags…'} />;
        }
        case 'toggle':
            return <span className="sopb-detail-static">Cannot be skipped</span>;
        case 'checkIn':
            return (
                <select value={details.checkIn ?? 'timestamp'} onChange={e => onSet('checkIn', e.target.value as CheckInKind)}>
                    {CHECK_IN_KINDS.map(k => <option key={k} value={k}>{CHECK_IN_LABELS[k]}</option>)}
                </select>
            );
        case 'cultivation': {
            const c = details.cultivation ?? { phase: 'flowering' as CultivationPhase, week: 1 };
            return (
                <span className="sopb-detail-group">
                    <select value={c.phase} onChange={e => onSet('cultivation', { ...c, phase: e.target.value as CultivationPhase })}>
                        {CULTIVATION_PHASES.map(p => <option key={p} value={p}>{CULTIVATION_PHASE_LABELS[p]}</option>)}
                    </select>
                    <label>wk <input type="number" min={1} max={52} value={c.week} onChange={e => onSet('cultivation', { ...c, week: Math.max(1, parseInt(e.target.value) || 1) })} /></label>
                    <label>day <input type="number" min={1} max={366} value={c.day ?? ''} placeholder="–" onChange={e => { const d = parseInt(e.target.value); onSet('cultivation', { ...c, day: Number.isFinite(d) && d > 0 ? d : undefined }); }} /></label>
                </span>
            );
        }
        case 'extraction': {
            const x = details.extraction ?? {};
            return (
                <span className="sopb-detail-group sopb-detail-group--wrap">
                    <input value={x.inputType ?? ''} placeholder="In (fresh frozen)" onChange={e => onSet('extraction', { ...x, inputType: e.target.value || undefined })} />
                    <span>→</span>
                    <input value={x.outputType ?? ''} placeholder="Out (bubble hash)" onChange={e => onSet('extraction', { ...x, outputType: e.target.value || undefined })} />
                    <label><input type="number" min={0} max={100} step={0.5} value={x.yieldPct ?? ''} placeholder="–" onChange={e => { const n = parseFloat(e.target.value); onSet('extraction', { ...x, yieldPct: Number.isFinite(n) ? n : undefined }); }} /> %</label>
                </span>
            );
        }
    }
};

/** Comma-separated text that commits to a string[] on blur / Enter. */
const ListField: React.FC<{ value: string[]; onChange: (v: string[]) => void; placeholder?: string }> = ({ value, onChange, placeholder }) => {
    const [text, setText] = useState(value.join(', '));
    useEffect(() => { setText(value.join(', ')); }, [value]);
    const commit = () => onChange(text.split(/[,\n]/).map(s => s.trim()).filter(Boolean));
    return (
        <input
            value={text}
            placeholder={placeholder}
            autoFocus={value.length === 0}
            onChange={e => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
        />
    );
};
