import React, { useState } from 'react';
import { ArrowRight, Check, Cloud, FileSpreadsheet, KeyRound, LayoutGrid, Sparkles, Users, X } from 'lucide-react';
import { useBilling, isTrialing } from '../contexts/BillingContext';
import { readTrialIntent } from '../services/billingApi';
import { TRIAL_DAYS, TRIAL_MICROCREDITS, formatCredits } from '../../shared/billing/plans';
import type { SettingsSection } from './settings/SettingsNav';

/**
 * Day-0 checklist for a new trialing workspace. Shown once (until dismissed or
 * finished — `localStorage['neurocann.onboarded']`). Each step hands off to the
 * screen that does the work; nothing here writes to the API itself.
 */

export const ONBOARDED_KEY = 'neurocann.onboarded';
const DRAFT_KEY = 'neurocann.onboarding';

export const isOnboarded = (): boolean => {
    try { return localStorage.getItem(ONBOARDED_KEY) !== null; } catch { return true; }
};

export const markOnboarded = (how: 'done' | 'skipped'): void => {
    try { localStorage.setItem(ONBOARDED_KEY, `${how}:${new Date().toISOString()}`); } catch { /* ignore */ }
};

export type FacilityModule = 'cultivation' | 'post_harvest' | 'extraction' | 'packaging';

const MODULES: { id: FacilityModule; label: string }[] = [
    { id: 'cultivation', label: 'Cultivation & plant map' },
    { id: 'post_harvest', label: 'Harvest, dry & trim' },
    { id: 'extraction', label: 'Extraction' },
    { id: 'packaging', label: 'Packaging & manifests' },
];

interface Draft { facilityName: string; modules: FacilityModule[]; done: string[]; }

const readDraft = (): Draft => {
    try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<Draft>;
            return {
                facilityName: typeof parsed.facilityName === 'string' ? parsed.facilityName : '',
                modules: Array.isArray(parsed.modules) ? parsed.modules.filter((m): m is FacilityModule => MODULES.some((x) => x.id === m)) : [],
                done: Array.isArray(parsed.done) ? parsed.done.filter((d): d is string => typeof d === 'string') : [],
            };
        }
    } catch { /* ignore */ }
    return { facilityName: '', modules: [], done: [] };
};

const writeDraft = (draft: Draft) => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* ignore */ }
};

export interface OnboardingNavigate {
    (view: string, section?: SettingsSection): void;
}

interface Props {
    /** Navigate the app: a view name, optionally a Settings section to open. */
    onNavigate: OnboardingNavigate;
    /** Signed-in user's display name for the greeting. */
    userName?: string;
    /** Test seam: render regardless of billing status / onboarded flag. */
    force?: boolean;
}

type StepId = 'facility' | 'first-value' | 'team' | 'metrc';

const STEPS: { id: StepId; title: string }[] = [
    { id: 'facility', title: 'Your facility' },
    { id: 'first-value', title: 'First win' },
    { id: 'team', title: 'Invite the crew' },
    { id: 'metrc', title: 'Metrc (optional)' },
];

export const OnboardingWizard: React.FC<Props> = ({ onNavigate, userName, force = false }) => {
    const { status } = useBilling();
    const [open, setOpen] = useState(() => force || !isOnboarded());
    const [draft, setDraft] = useState<Draft>(readDraft);
    const [step, setStep] = useState(0);
    const intent = readTrialIntent();

    const visible = open && (force || isTrialing(status));
    if (!visible) return null;

    const update = (patch: Partial<Draft>) => {
        setDraft((d) => {
            const next = { ...d, ...patch };
            writeDraft(next);
            return next;
        });
    };

    const close = (how: 'done' | 'skipped') => {
        markOnboarded(how);
        setOpen(false);
    };

    const go = (id: string, view: string, section?: SettingsSection) => {
        update({ done: Array.from(new Set([...draft.done, id])) });
        markOnboarded('done');
        setOpen(false);
        onNavigate(view, section);
    };

    const current = STEPS[step];
    const firstName = userName?.split(' ')[0];

    return (
        <div className="onboarding-backdrop" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
            <div className="onboarding-card">
                <button type="button" className="onboarding-close" onClick={() => close('skipped')} aria-label="Close">
                    <X size={16} />
                </button>

                <div className="onboarding-head">
                    <p className="onboarding-eyebrow"><Sparkles size={12} /> {TRIAL_DAYS}-day trial · {formatCredits(status?.credits.availableMicrocredits ?? TRIAL_MICROCREDITS)} AI credits</p>
                    <h2 id="onboarding-title" className="onboarding-title">
                        {firstName ? `Welcome, ${firstName}.` : 'Welcome.'} Let's get your floor in.
                    </h2>
                    <p className="onboarding-sub">Four quick steps. Skip any of them — you can come back from Settings.</p>
                </div>

                <ol className="onboarding-steps" aria-label="Setup steps">
                    {STEPS.map((s, i) => (
                        <li key={s.id}>
                            <button
                                type="button"
                                className={`onboarding-step ${i === step ? 'active' : ''} ${draft.done.includes(s.id) ? 'done' : ''}`}
                                onClick={() => setStep(i)}
                                aria-current={i === step ? 'step' : undefined}
                            >
                                <span className="onboarding-step-num">{draft.done.includes(s.id) ? <Check size={12} strokeWidth={3} /> : i + 1}</span>
                                {s.title}
                            </button>
                        </li>
                    ))}
                </ol>

                <div className="onboarding-body">
                    {current.id === 'facility' && (
                        <>
                            <label className="billing-field onboarding-field">
                                <span>Facility name</span>
                                <input
                                    type="text" placeholder="e.g. Green Valley — Flower 1"
                                    value={draft.facilityName}
                                    onChange={(e) => update({ facilityName: e.target.value })}
                                    autoFocus
                                />
                            </label>
                            <p className="onboarding-label">What runs here?</p>
                            <div className="onboarding-chips">
                                {MODULES.map((m) => {
                                    const on = draft.modules.includes(m.id);
                                    return (
                                        <button
                                            key={m.id} type="button"
                                            className={`onboarding-chip ${on ? 'on' : ''}`}
                                            aria-pressed={on}
                                            onClick={() => update({ modules: on ? draft.modules.filter((x) => x !== m.id) : [...draft.modules, m.id] })}
                                        >
                                            {on && <Check size={12} strokeWidth={3} />} {m.label}
                                        </button>
                                    );
                                })}
                            </div>
                            {intent && (
                                <p className="onboarding-note">
                                    From pricing: {intent.planCode === 'workspace_annual' ? 'annual' : 'monthly'} workspace
                                    {intent.metrcSeats > 0 ? ` with ${intent.metrcSeats} Metrc writer seat${intent.metrcSeats === 1 ? '' : 's'}` : ''}. Nothing is charged during the trial.
                                </p>
                            )}
                            <div className="onboarding-actions">
                                <button type="button" className="btn-primary text-sm px-4 py-2" onClick={() => { update({ done: Array.from(new Set([...draft.done, 'facility'])) }); setStep(1); }}>
                                    Next <ArrowRight size={14} />
                                </button>
                            </div>
                        </>
                    )}

                    {current.id === 'first-value' && (
                        <>
                            <p className="onboarding-label">Pick the fastest way to see your own facility in here.</p>
                            <div className="onboarding-options">
                                <button type="button" className="onboarding-option" onClick={() => go('first-value', 'settings', 'rooms')}>
                                    <LayoutGrid size={18} />
                                    <span>
                                        <b>Import a room schematic</b>
                                        <small>Drop a floor plan or a phone photo of a sketch; the AI proposes benches × positions. Uses a few trial credits.</small>
                                    </span>
                                </button>
                                <button type="button" className="onboarding-option" onClick={() => go('first-value', 'plant-map')}>
                                    <FileSpreadsheet size={18} />
                                    <span>
                                        <b>Upload a room sheet</b>
                                        <small>Your existing room-map / health-report workbook becomes a live table map with rot scores.</small>
                                    </span>
                                </button>
                                <button type="button" className="onboarding-option" onClick={() => go('first-value', 'settings', 'licenses')}>
                                    <KeyRound size={18} />
                                    <span>
                                        <b>Add licenses &amp; strains</b>
                                        <small>Two minutes of setup so harvests, packages and reports land on the right license.</small>
                                    </span>
                                </button>
                            </div>
                            <div className="onboarding-actions">
                                <button type="button" className="btn-ghost text-sm" onClick={() => setStep(2)}>Later</button>
                            </div>
                        </>
                    )}

                    {current.id === 'team' && (
                        <>
                            <div className="onboarding-callout">
                                <Users size={16} />
                                <span><b>Always free — $0/seat.</b> Trimmers, growers, lab and harvest techs log work, complete tasks and read the plant map without a subscription seat.</span>
                            </div>
                            <p className="onboarding-label">Only people who write to Metrc through NeuroCann ever need a paid writer seat, and that comes later.</p>
                            <div className="onboarding-actions">
                                <button type="button" className="btn-ghost text-sm" onClick={() => setStep(3)}>Later</button>
                                <button type="button" className="btn-primary text-sm px-4 py-2" onClick={() => go('team', 'settings', 'team')}>
                                    Invite team <ArrowRight size={14} />
                                </button>
                            </div>
                        </>
                    )}

                    {current.id === 'metrc' && (
                        <>
                            <div className="onboarding-callout">
                                <Cloud size={16} />
                                <span><b>Read-only Metrc preview.</b> Paste your own T3 secret key in Settings → Metrc to mirror packages, plants and harvests every 15 minutes.</span>
                            </div>
                            <p className="onboarding-label">
                                Signing in with a Metrc login — and submitting transfers from here — needs a payment method and a Metrc writer seat. Skip this until you're ready.
                            </p>
                            <div className="onboarding-actions">
                                <button type="button" className="btn-ghost text-sm" onClick={() => close('done')}>Finish</button>
                                <button type="button" className="btn-new-batch text-sm px-4 py-2" onClick={() => go('metrc', 'settings', 'metrc-sync')}>
                                    Connect Metrc <ArrowRight size={14} />
                                </button>
                            </div>
                        </>
                    )}
                </div>

                <div className="onboarding-foot">
                    <button type="button" className="onboarding-skip" onClick={() => close('skipped')}>Skip for now</button>
                    <span className="onboarding-progress">{step + 1} / {STEPS.length}</span>
                </div>
            </div>
        </div>
    );
};
