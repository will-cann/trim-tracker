import { useState, useEffect, useCallback } from 'react';
import { Plus, BookOpen, Pencil, Trash2, Copy } from 'lucide-react';
import type { ProcessTemplate, SOPDomain } from '../../types/definitions';
import { apiService } from '../../services/apiService';
import { CenteredSpinner } from '../Spinner';
import { DashboardHeader } from '../ui';
import { CultivationSOPBuilder } from '../Cultivation/CultivationSOPBuilder';
import { ProcessTemplateList } from '../Extraction/ProcessTemplateList';
import { PHASE_LABELS, PHASE_ORDER } from '../Cultivation/cultivationSOPAdapter';

// ── Domain tab config ───────────────────────────────────────────────────────

const DOMAIN_TABS: { domain: SOPDomain; label: string; color: string; available?: boolean }[] = [
    { domain: 'cultivation', label: 'Cultivation', color: '#3BB570', available: true },
    { domain: 'extraction', label: 'Extraction', color: '#1C9EFF', available: true },
    { domain: 'processing', label: 'Processing', color: '#FA9E52' },
    { domain: 'compliance', label: 'Compliance', color: '#DF5B59' },
    { domain: 'facility', label: 'Facility', color: '#959595' },
];

// ── Component ───────────────────────────────────────────────────────────────

export function SOPsDashboard() {
    const [domain, setDomain] = useState<SOPDomain>('cultivation');
    const [templates, setTemplates] = useState<ProcessTemplate[]>([]);
    const [loading, setLoading] = useState(true);

    // Editor state
    const [editing, setEditing] = useState<ProcessTemplate | 'new' | null>(null);

    // Fetch templates for current domain
    const loadTemplates = useCallback(async () => {
        setLoading(true);
        try {
            const all = await apiService.getProcessTemplates(domain);
            setTemplates(all);
        } catch (e) {
            console.error('Failed to load SOPs:', e);
        } finally {
            setLoading(false);
        }
    }, [domain]);

    useEffect(() => { loadTemplates(); }, [loadTemplates]);

    // Delete handler
    const handleDelete = async (id: string) => {
        try {
            await apiService.deleteProcessTemplate(id);
            loadTemplates();
        } catch (e) {
            console.error('Failed to delete SOP:', e);
        }
    };

    // Duplicate handler — opens the builder with an unsaved copy so operators
    // can tailor a preset (or custom SOP) without overwriting the original.
    const handleDuplicate = (template: ProcessTemplate) => {
        setEditing({
            ...template,
            id: '',
            name: `${template.name} (Copy)`,
            isPreset: false,
        });
    };

    // ── If editing cultivation, show the builder ──────────────────────────
    if (editing !== null && domain === 'cultivation') {
        return (
            <CultivationSOPBuilder
                initialTemplate={editing === 'new' ? undefined : editing}
                onBack={() => setEditing(null)}
                onSaved={() => { setEditing(null); loadTemplates(); }}
            />
        );
    }

    // ── List view ───────────────────────────────────────────────────────────
    return (
        <div className="dashboard">
            <DashboardHeader
                eyebrow="Operations"
                title="SOPs"
                density="compact"
                actions={
                    domain !== 'extraction' ? (
                        <button className="btn-new-batch" onClick={() => setEditing('new')}>
                            <Plus size={16} /> New SOP
                        </button>
                    ) : undefined
                }
            />

            {/* Domain tabs */}
            <div className="extraction-tabs">
                {DOMAIN_TABS.map(tab => {
                    const disabled = tab.available !== true;
                    return (
                        <button
                            key={tab.domain}
                            className={`extraction-tab ${domain === tab.domain ? 'extraction-tab--active' : ''}`}
                            onClick={disabled ? undefined : () => { setDomain(tab.domain); setEditing(null); }}
                            style={disabled ? { opacity: 0.4, cursor: 'default' } : undefined}
                            title={disabled ? 'Coming soon' : undefined}
                        >
                            {tab.label}
                            {disabled && <span style={{ fontSize: '0.6rem', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#959595', marginLeft: 4 }}>Soon</span>}
                        </button>
                    );
                })}
            </div>

            {/* Extraction: delegate to existing ProcessTemplateList */}
            {domain === 'extraction' ? (
                <ProcessTemplateList />
            ) : loading ? (
                <CenteredSpinner />
            ) : templates.length === 0 ? (
                <div className="sops-empty">
                    <BookOpen size={32} color="#C0C0C0" />
                    <p>Define your {domain.toLowerCase()} workflows as reusable templates. SOPs can auto-generate tasks when launched.</p>
                    <button className="btn-primary" onClick={() => setEditing('new')}>
                        <Plus size={14} /> Create {domain} SOP
                    </button>
                </div>
            ) : (
                <div className="sops-list">
                    {templates.map(t => (
                        <div key={t.id} className="sops-card" onClick={() => setEditing(t)}>
                            <div className="sops-card-main">
                                <div className="sops-card-title">{t.name}</div>
                                {t.description && <div className="sops-card-desc">{t.description}</div>}
                                <div className="sops-card-meta">
                                    {t.phaseDurations && (
                                        <span className="sops-card-phases">
                                            {PHASE_ORDER
                                                .filter(p => (t.phaseDurations?.[p] ?? 0) > 0)
                                                .map(p => `${PHASE_LABELS[p] ?? p} ${t.phaseDurations![p]}w`)
                                                .join(' / ')}
                                        </span>
                                    )}
                                    <span className="sops-card-steps">{t.steps.length} events</span>
                                    {t.isPreset && <span className="sops-card-badge">Preset</span>}
                                </div>
                            </div>
                            <div className="sops-card-actions" onClick={e => e.stopPropagation()}>
                                <button className="btn-ghost" onClick={() => setEditing(t)} title="Edit">
                                    <Pencil size={14} />
                                </button>
                                <button className="btn-ghost" onClick={() => handleDuplicate(t)} title="Duplicate">
                                    <Copy size={14} />
                                </button>
                                {!t.isPreset && (
                                    <button className="btn-ghost" onClick={() => handleDelete(t.id)} title="Delete">
                                        <Trash2 size={14} color="#DF5B59" />
                                    </button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
