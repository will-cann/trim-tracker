import React, { useState, useRef } from 'react';
import {
    ArrowRight, FileText, Scissors, Sprout, ClipboardList,
    Leaf, Radio, ChevronDown, type LucideIcon, Thermometer,
    MoveRight, Package, User, Scale, ArrowRightLeft, Trash2,
    Check, Shield, Dna, DoorOpen, Camera, X, Loader2, Stethoscope, Cigarette,
} from 'lucide-react';
import { VoicePill } from './VoicePill';
import { SourcesDropdown } from './SourcesDropdown';
import { AMBIENT_ENABLED } from '../lib/featureFlags';
import type { PreparedPhoto } from '../lib/imagePrep';
import type { ConversationSummary, Harvest, License, SpeechMode, TrimSession } from '../types/definitions';
import type { PlantMapSummaryItem } from '../hooks/usePlantMapSummary';
import { workflow, type PersonalWorkspace } from '../lib/workspace';
import './workspaceRecommendation.css';

// ── Setup status for first-run checklist ──
export interface FacilitySetupStatus {
    hasLicenses: boolean;
    hasStrains: boolean;
    hasRooms: boolean;
    loading: boolean;
}

const SetupChecklist: React.FC<{
    setup: FacilitySetupStatus;
    initiallyCollapsed: boolean;
    onNavigateToSettings: (section: 'licenses' | 'strains' | 'rooms') => void;
}> = ({ setup, initiallyCollapsed, onNavigateToSettings }) => {
    const [collapsed, setCollapsed] = useState(initiallyCollapsed);

    if (setup.loading) return null;

    const steps = [
        { key: 'licenses', label: 'Add a facility license', desc: 'Required for harvests, sessions, and compliance', done: setup.hasLicenses, icon: Shield },
        { key: 'strains', label: 'Add your strains', desc: 'Needed for tracking harvests and plant batches', done: setup.hasStrains, icon: Dna },
        { key: 'rooms', label: 'Set up a room', desc: 'Used for plant map and room assignments', done: setup.hasRooms, icon: DoorOpen },
    ] as const;

    const doneCount = steps.filter(s => s.done).length;
    if (doneCount === 3) return null; // All done — hide checklist

    return (
        <div style={{
            width: '100%',
            maxWidth: 520,
            margin: '0 auto 24px',
        }}>
            <button
                type="button"
                aria-expanded={!collapsed}
                onClick={() => setCollapsed(!collapsed)}
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    width: '100%',
                    padding: '10px 16px',
                    background: '#FBFAF7',
                    border: '1px solid #E7E4DC',
                    borderRadius: collapsed ? 10 : '10px 10px 0 0',
                    cursor: 'pointer',
                    transition: 'border-radius 0.15s ease',
                }}
            >
                {/* Progress ring */}
                <svg width="24" height="24" viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
                    <circle cx="12" cy="12" r="10" fill="none" stroke="#E7E4DC" strokeWidth="2.5" />
                    <circle
                        cx="12" cy="12" r="10" fill="none"
                        stroke="#3BB570" strokeWidth="2.5"
                        strokeDasharray={`${(doneCount / 3) * 62.83} 62.83`}
                        strokeLinecap="round"
                        transform="rotate(-90 12 12)"
                        style={{ transition: 'stroke-dasharray 0.3s ease' }}
                    />
                    <text x="12" y="12" textAnchor="middle" dominantBaseline="central"
                        style={{ fontSize: '11px', fontWeight: 700, fill: '#1C1B18' }}>
                        {doneCount}/3
                    </text>
                </svg>
                <span style={{ flex: 1, textAlign: 'left', fontSize: '0.8125rem', fontWeight: 600, color: '#1C1B18' }}>
                    Set up your facility
                </span>
                <ChevronDown size={14} color="#9A968B" style={{
                    transform: collapsed ? 'none' : 'rotate(180deg)',
                    transition: 'transform 0.15s ease',
                }} />
            </button>

            {!collapsed && (
                <div style={{
                    border: '1px solid #E7E4DC',
                    borderTop: 'none',
                    borderRadius: '0 0 var(--r-card) var(--r-card)',
                    overflow: 'hidden',
                }}>
                    {steps.map((step, idx) => {
                        const Icon = step.icon;
                        return (
                            <button
                                key={step.key}
                                onClick={step.done ? undefined : () => onNavigateToSettings(step.key)}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 12,
                                    width: '100%',
                                    padding: '12px 16px',
                                    background: step.done ? '#FBFAF7' : '#fff',
                                    border: 'none',
                                    borderTop: idx > 0 ? '1px solid #F6F5F0' : 'none',
                                    cursor: step.done ? 'default' : 'pointer',
                                    textAlign: 'left',
                                    transition: 'background 0.1s ease',
                                    opacity: step.done ? 0.55 : 1,
                                }}
                                onMouseEnter={e => { if (!step.done) (e.currentTarget.style.background = '#F8FBF9'); }}
                                onMouseLeave={e => { if (!step.done) (e.currentTarget.style.background = '#fff'); }}
                            >
                                <div style={{
                                    width: 28,
                                    height: 28,
                                    borderRadius: 10,
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    background: step.done ? '#E4F3EA' : '#F6F5F0',
                                    flexShrink: 0,
                                }}>
                                    {step.done
                                        ? <Check size={14} color="#3BB570" strokeWidth={3} />
                                        : <Icon size={14} color="#9A968B" />
                                    }
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{
                                        fontSize: '0.8125rem',
                                        fontWeight: 500,
                                        color: step.done ? '#9A968B' : '#1C1B18',
                                        textDecoration: step.done ? 'line-through' : 'none',
                                    }}>
                                        {step.label}
                                    </div>
                                    {!step.done && (
                                        <div style={{ fontSize: '0.6875rem', color: '#9A968B', marginTop: 1 }}>
                                            {step.desc}
                                        </div>
                                    )}
                                </div>
                                {!step.done && (
                                    <ArrowRight size={14} color="#CFCAC0" style={{ flexShrink: 0 }} />
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

// ── Static suggestions — one per domain, contextually useful ──
// Suggestions share one accent tint: the four hues are reserved for status.
const SUGGESTION_COLOR = 'var(--accent-text)';
const SUGGESTIONS: { text: string; icon: LucideIcon; color: string }[] = [
    { text: 'Start a trim session', icon: Scissors, color: SUGGESTION_COLOR },
    { text: 'Plan a harvest', icon: Sprout, color: SUGGESTION_COLOR },
    { text: 'Plant new clones', icon: Leaf, color: SUGGESTION_COLOR },
    { text: 'Schedule an IPM task', icon: ClipboardList, color: SUGGESTION_COLOR },
];

// ── Full workflow catalog ──
interface WorkflowItem { text: string; icon: LucideIcon }
interface WorkflowCategory { label: string; color: string; items: WorkflowItem[] }

const WORKFLOW_CATEGORIES: WorkflowCategory[] = [
    {
        label: 'Trim',
        color: 'var(--ink-2)',
        items: [
            { text: 'Start a trim session', icon: Scissors },
            { text: 'Add batches to session', icon: Package },
            { text: 'Assign trimmers', icon: User },
            { text: 'Submit completed batches', icon: Package },
        ],
    },
    {
        label: 'Harvest & Extraction',
        color: 'var(--ink-2)',
        items: [
            { text: 'Harvest for fresh frozen', icon: Sprout },
            { text: 'Record harvest weights', icon: Scale },
            { text: 'Allocate to flower & trim', icon: ArrowRightLeft },
            { text: 'Record extraction run', icon: Thermometer },
        ],
    },
    {
        label: 'Plants',
        color: 'var(--ink-2)',
        items: [
            { text: 'Plant new clones', icon: Leaf },
            { text: 'Move between rooms', icon: MoveRight },
            { text: 'Track plant health issue', icon: Thermometer },
            { text: 'Change growth phase', icon: Sprout },
        ],
    },
    {
        label: 'Operations',
        color: 'var(--ink-2)',
        items: [
            { text: 'Schedule an IPM task', icon: ClipboardList },
            { text: 'Weekly trim report', icon: Scale },
            { text: 'Flower-to-waste ratio', icon: Thermometer },
        ],
    },
];

// ── Derive a category color from conversation title keywords ──
const getCategoryColor = (title: string): string => {
    const t = title.toLowerCase();
    const known = ['trim', 'session', 'harvest', 'extraction', 'frozen', 'rosin', 'plant', 'clone', 'veg', 'flower', 'ipm', 'task', 'schedule', 'report'];
    return known.some(k => t.includes(k)) ? 'var(--accent)' : 'var(--line-strong)';
};

const formatRelativeTime = (dateStr: string) => {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
};

interface WorkspaceContext {
    session?: TrimSession | null;
    harvests?: Pick<Harvest, 'status'>[];
    plantMapSummary?: Pick<PlantMapSummaryItem, 'roomId' | 'contaminants'>[];
}

// Only describe work we can confirm from the existing chat context. Missing or
// empty data can also mean a request hasn't finished, not that a room is clear.
function recommendationFor(workspace: PersonalWorkspace, { session, harvests, plantMapSummary }: WorkspaceContext) {
    const view = workspace.home === 'ai' ? workspace.pins[0] : workspace.home;
    if (!view) return null;
    const item = workflow(view, workspace.focus);
    if (view === 'dashboard' && session && !session.completedAt && !session.endTime) {
        const active = session.entries.filter(entry => entry.status === 'active').length;
        if (active) return {
            ...item, action: 'Continue the trim session',
            detail: active === 1 ? 'One batch is in progress.' : `${active} batches are in progress.`,
        };
    }
    if (view === 'plant-map' && plantMapSummary) {
        const rooms = new Set(plantMapSummary.filter(room => room.contaminants.length).map(room => room.roomId)).size;
        if (rooms) return { ...item, detail: rooms === 1 ? 'One room has a flagged issue.' : `${rooms} rooms have flagged issues.` };
    }
    if (view === 'harvests' && harvests) {
        const open = harvests.filter(harvest => harvest.status !== 'completed').length;
        if (open) return { ...item, detail: open === 1 ? 'One harvest is still open.' : `${open} harvests are still open.` };
    }
    return item;
}

interface AIEmptyStateProps extends WorkspaceContext {
    onSend: (text: string) => void;
    onStartAmbient: () => void;
    onFileUpload: (file: File) => void;
    onPhotoAttach?: (file: File) => void;
    attachedPhoto?: PreparedPhoto | null;
    preparingPhoto?: boolean;
    onClearPhoto?: () => void;
    isLoading: boolean;
    isExecuting: boolean;
    // Voice
    isListening: boolean;
    voiceMode: SpeechMode;
    onToggleListening: () => void;
    onSwitchMode: (mode: SpeechMode) => void;
    micError?: string | null;
    // Conversations
    conversations: ConversationSummary[];
    onSelectConversation: (id: string) => void;
    onDeleteConversation: (id: string) => void;
    // Drag state
    isDragOver: boolean;
    onDragOver: (e: React.DragEvent) => void;
    onDragLeave: () => void;
    onDrop: (e: React.DragEvent) => void;
    // Textarea ref from parent for injected voice text
    textareaRef: React.RefObject<HTMLTextAreaElement | null>;
    inputText: string;
    onInputChange: (text: string) => void;
    onSubmit: (e: React.FormEvent) => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
    // Setup status
    facilitySetup?: FacilitySetupStatus;
    /** Quick "Log plant issue" flow — a direct action chip, not an AI prompt. */
    onLogPlantIssue?: () => void;
    /** "Pre-roll run" sheet — a direct action chip, not an AI prompt. */
    onRunPrerolls?: () => void;
    onNavigateToSettings?: (section: 'licenses' | 'strains' | 'rooms') => void;
    workspace?: PersonalWorkspace | null;
    onOpenWorkspace?: () => void;
    onPersonalize?: () => void;
    // License selector (inline in input)
    licenses?: License[];
    activeLicenseId?: string | null;
    onLicenseChange?: (id: string) => void;
    /** The widget grid (`HomeWidgets`), rendered under the command box. */
    widgets?: React.ReactNode;
    /** Customize mode: the widgets take the whole surface and the command box steps aside. */
    customizing?: boolean;
}

export const AIEmptyState: React.FC<AIEmptyStateProps> = ({
    onSend,
    onStartAmbient,
    onFileUpload,
    onPhotoAttach,
    attachedPhoto,
    preparingPhoto,
    onClearPhoto,
    isLoading,
    isExecuting,
    isListening,
    voiceMode,
    onToggleListening,
    onSwitchMode,
    micError,
    conversations,
    onSelectConversation,
    onDeleteConversation,
    isDragOver: _isDragOver,
    onDragOver,
    onDragLeave,
    onDrop,
    textareaRef,
    inputText,
    onInputChange,
    onSubmit,
    onKeyDown,
    facilitySetup,
    workspace,
    onOpenWorkspace,
    onPersonalize,
    session,
    harvests,
    plantMapSummary,
    onNavigateToSettings,
    onLogPlantIssue,
    onRunPrerolls,
    licenses = [],
    activeLicenseId,
    onLicenseChange,
    widgets,
    customizing,
}) => {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const photoInputRef = useRef<HTMLInputElement>(null);
    const [showAllWorkflows, setShowAllWorkflows] = useState(false);
    const recommendation = workspace && onOpenWorkspace
        ? recommendationFor(workspace, { session, harvests, plantMapSummary }) : null;
    const suggestions = recommendation ? [] : workspace?.pins.map(view => {
        const { prompt, icon } = workflow(view, workspace.focus);
        return { text: prompt, icon, color: SUGGESTION_COLOR };
    }) ?? SUGGESTIONS;
    // A facility with no licence, strain or room can't act on any recommendation yet:
    // keep the setup steps open and directly under the headline instead of folded away.
    const nothingSetUp = !!facilitySetup && !facilitySetup.loading
        && !facilitySetup.hasLicenses && !facilitySetup.hasStrains && !facilitySetup.hasRooms;
    const checklist = facilitySetup && onNavigateToSettings && (
        <SetupChecklist setup={facilitySetup} initiallyCollapsed={!!recommendation && !nothingSetUp} onNavigateToSettings={onNavigateToSettings} />
    );

    // Customize mode hides everything but the widgets. The siblings stay in the
    // tree as `false` so the widget node keeps its position and its edit state.
    const quiet = !!customizing && !!widgets;

    return (
        <div
            className={`ai-home-empty${recommendation ? ' ai-launchpad' : ''}${quiet ? ' ai-home-customizing' : ''}`}
            onDrop={onDrop}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
        >
            {quiet ? null : recommendation ? (
                <section className="ai-recommendation" aria-label="Recommended workspace">
                    <h1>{recommendation.action}</h1>
                    <p>{recommendation.detail}</p>
                    <div className="ai-recommendation-actions">
                        <button type="button" className="ai-recommendation-open" onClick={onOpenWorkspace}>
                            Open {recommendation.label} <ArrowRight size={17} aria-hidden="true" />
                        </button>
                        {onPersonalize && (
                            <button type="button" className="ai-recommendation-change" onClick={onPersonalize}
                                aria-label="Change recommended workspace">
                                Change
                            </button>
                        )}
                    </div>
                </section>
            ) : checklist}
            {!quiet && recommendation && nothingSetUp && checklist}

            {/* Primary input */}
            {!quiet && <form onSubmit={onSubmit} className="ai-hero-form">
                <div className="ai-hero-input">
                    {(attachedPhoto || preparingPhoto) && (
                        <div className="flex items-center gap-2 px-3 pt-2">
                            {attachedPhoto ? (
                                <div className="relative inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 p-1 pr-2">
                                    <img src={attachedPhoto.previewUrl} alt="Attached plant photo" className="h-10 w-10 rounded object-cover" />
                                    <span className="text-xs text-gray-600">Photo attached</span>
                                    {onClearPhoto && (
                                        <button type="button" onClick={onClearPhoto} aria-label="Remove attached photo" className="text-gray-400 hover:text-gray-700 p-0.5">
                                            <X size={14} />
                                        </button>
                                    )}
                                </div>
                            ) : (
                                <span className="inline-flex items-center gap-1.5 text-xs text-gray-500">
                                    <Loader2 size={12} className="animate-spin" /> Preparing photo…
                                </span>
                            )}
                        </div>
                    )}
                    <textarea
                        ref={textareaRef}
                        value={inputText}
                        onChange={(e) => onInputChange(e.target.value)}
                        onKeyDown={onKeyDown}
                        aria-label="Message NeuroCann"
                        placeholder="What needs to happen?"
                        rows={2}
                        disabled={isLoading || isExecuting}
                    />
                    <div className="ai-hero-toolbar">
                        <div className="ai-hero-toolbar-left">
                            <button
                                type="button"
                                className="ai-hero-import"
                                onClick={() => fileInputRef.current?.click()}
                                title="Import CSV"
                            >
                                <FileText size={16} />
                            </button>
                            {onPhotoAttach && (
                                <button
                                    type="button"
                                    className="ai-hero-import"
                                    onClick={() => photoInputRef.current?.click()}
                                    title="Attach plant photo"
                                    aria-label="Attach plant photo"
                                >
                                    <Camera size={16} />
                                </button>
                            )}
                            <SourcesDropdown
                                licenses={licenses}
                                activeLicenseId={activeLicenseId ?? null}
                                onLicenseChange={onLicenseChange}
                            />
                        </div>
                        <div className="ai-hero-toolbar-right">
                            <VoicePill
                                isListening={isListening}
                                mode={voiceMode}
                                onToggleListening={onToggleListening}
                                onSwitchMode={onSwitchMode}
                                error={micError}
                            />
                            <button
                                type="submit"
                                aria-label="Send message"
                                disabled={(!inputText.trim() && !attachedPhoto) || isLoading || isExecuting || !!preparingPhoto}
                                className="ai-hero-send"
                            >
                                <ArrowRight size={18} />
                            </button>
                        </div>
                    </div>
                </div>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv"
                    onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) onFileUpload(file);
                        e.target.value = '';
                    }}
                    className="hidden"
                />
                {onPhotoAttach && (
                    <input
                        ref={photoInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) onPhotoAttach(file);
                            e.target.value = '';
                        }}
                        className="hidden"
                    />
                )}
            </form>}

            {!quiet && (onLogPlantIssue || onRunPrerolls || suggestions.length > 0) && <div className="ai-suggestions">
                {onRunPrerolls && (
                    <button
                        onClick={onRunPrerolls}
                        className="ai-suggestion-chip"
                        type="button"
                        data-testid="preroll-run-chip"
                        style={{
                            '--chip-color': '#047857',
                            '--chip-bg': 'rgba(5, 150, 105, 0.1)',
                            '--chip-bg-hover': 'rgba(5, 150, 105, 0.18)',
                        } as React.CSSProperties}
                    >
                        <Cigarette size={14} />
                        Make pre-rolls
                    </button>
                )}
                {onLogPlantIssue && (
                    <button
                        onClick={onLogPlantIssue}
                        className="ai-suggestion-chip"
                        type="button"
                        style={{
                            '--chip-color': 'var(--status-warn-text)',
                            '--chip-bg': 'var(--status-warn-soft)',
                            '--chip-bg-hover': 'rgba(201, 122, 43, 0.22)',
                        } as React.CSSProperties}
                    >
                        <Stethoscope size={14} />
                        Log a plant issue
                    </button>
                )}
                {suggestions.map((s) => {
                    const Icon = s.icon;
                    return (
                        <button
                            key={s.text}
                            onClick={() => onSend(s.text)}
                            className="ai-suggestion-chip"
                            type="button"
                            style={{
                                '--chip-color': s.color,
                                '--chip-bg': 'var(--accent-soft)',
                                '--chip-bg-hover': 'rgba(59, 181, 112, 0.28)',
                            } as React.CSSProperties}
                        >
                            <Icon size={14} />
                            {s.text}
                        </button>
                    );
                })}
            </div>}

            {/* Home widgets: greeting → command box → grid */}
            {widgets && <div className="ai-home-widgets">{widgets}</div>}

            {/* Feature cards: Ambient (gated) */}
            {!quiet && AMBIENT_ENABLED && (
                <div className="ai-features">
                    <button
                        className={`ai-feature-card${isListening && voiceMode === 'ambient' ? ' ai-feature-active' : ''}`}
                        onClick={onStartAmbient}
                        type="button"
                    >
                        <div className="ai-feature-icon" style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}>
                            <Radio size={16} />
                        </div>
                        <div className="ai-feature-text">
                            <span className="ai-feature-title">Ambient Listening</span>
                            <span className="ai-feature-desc">
                                {isListening && voiceMode === 'ambient'
                                    ? 'Listening — tasks created automatically'
                                    : 'Leave the mic on — tasks captured as your team talks'}
                            </span>
                        </div>
                    </button>
                </div>
            )}

            {/* Recent conversations — inline */}
            {!quiet && conversations.length > 0 && (
                <div className="ai-recent">
                    <span className="ai-recent-label">Recent</span>
                    <div className="ai-recent-list">
                        {conversations.slice(0, 5).map((convo) => {
                            const catColor = getCategoryColor(convo.title);
                            return (
                                <div key={convo.id} className="ai-recent-item">
                                    <button type="button" className="ai-recent-open" onClick={() => onSelectConversation(convo.id)}>
                                        <span className="ai-recent-dot" style={{ background: catColor }} />
                                        <span className="ai-recent-title">{convo.title}</span>
                                        <span className="ai-recent-time">{formatRelativeTime(convo.updatedAt)}</span>
                                    </button>
                                    <button
                                        aria-label={`Delete conversation: ${convo.title}`}
                                        onClick={() => onDeleteConversation(convo.id)}
                                        className="ai-recent-delete"
                                        type="button"
                                    >
                                        <Trash2 size={11} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {!quiet && recommendation && !nothingSetUp && checklist}

            {/* All workflows — progressive disclosure with category preview */}
            {!quiet && <div className="ai-wf-section">
                <button
                    className={`ai-wf-toggle${showAllWorkflows ? ' open' : ''}`}
                    onClick={() => setShowAllWorkflows(v => !v)}
                    aria-expanded={showAllWorkflows}
                    type="button"
                >
                    <span className="ai-wf-toggle-label">Explore all workflows</span>
                    {!recommendation && !showAllWorkflows && (
                        <span className="ai-wf-preview-cats">
                            {WORKFLOW_CATEGORIES.map(cat => (
                                <span key={cat.label} className="ai-wf-preview-dot" style={{ background: cat.color }} />
                            ))}
                        </span>
                    )}
                    <ChevronDown size={13} />
                </button>
                <div className={`ai-wf-expand${showAllWorkflows ? ' open' : ''}`} inert={!showAllWorkflows} aria-hidden={!showAllWorkflows}>
                    <div className="ai-wf-expand-inner">
                        <div className="ai-workflows">
                            {WORKFLOW_CATEGORIES.map((cat) => (
                                <div key={cat.label} className="ai-wf-group">
                                    <span className="ai-wf-label" style={{ color: cat.color }}>{cat.label}</span>
                                    <div className="ai-wf-items">
                                        {cat.items.map((w) => {
                                            const Icon = w.icon;
                                            return (
                                                <button
                                                    key={w.text}
                                                    onClick={() => onSend(w.text)}
                                                    className="ai-wf-item"
                                                    type="button"
                                                >
                                                    <Icon size={13} style={{ color: cat.color, flexShrink: 0 }} />
                                                    {w.text}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </div>}

            {/* Mic error */}
            {!quiet && micError && (
                <p className="text-xs" style={{ color: 'var(--color-waste)' }}>{micError}</p>
            )}
        </div>
    );
};
