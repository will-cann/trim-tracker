import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { Focus, HomeWidgetFlags } from '../../../shared/workspace';
import type { ConversationSummary, Harvest, HumanTask, TrimSession } from '../../types/definitions';
import { useAuth } from '../../contexts/authContext';
import { useBilling } from '../../contexts/BillingContext';
import { apiService } from '../../services/apiService';
import { requestViewSelection } from '../../lib/viewSelection';
import { ff } from '../../utils/featureFlags';
import type { WidgetAction, WidgetContext } from './types';
import { useHomeLayout } from './useHomeLayout';
import { WidgetGrid } from './WidgetGrid';
import { WidgetCatalogue } from './WidgetCatalogue';
import './home.css';

export interface HomeWidgetsProps {
    tasks: HumanTask[];
    harvests: Harvest[];
    session: TrimSession | null;
    conversations: ConversationSummary[];
    /** The person's work focus (their saved workspace or the inferred one); seeds the default layout. */
    focus: Focus;
    /** Bumped by App after a confirmed AI action or a saved plant issue; widgets reload, never poll. */
    refreshKey?: number;
    onNavigate: (view: string) => void;
    onLogPlantIssue?: () => void;
    onSelectConversation?: (id: string) => void;
    onCompleteTask?: (id: string) => Promise<void> | void;
    /** "New conversation": put the cursor in the command box. */
    onFocusComposer?: () => void;
    /** Customize mode on/off, so the home can hide the command box while editing. */
    onEditingChange?: (editing: boolean) => void;
}

const FOCUS_REFRESH_MS = 30_000;
const CATALOGUE_SIDE_BY_SIDE_PX = 1024;

/**
 * The widget home: a header row with Customize, the grid, and in customize
 * mode the edit bar and the catalogue. Data comes only from existing
 * endpoints; layout persists in `users.work_preferences` through
 * `manage-profile`.
 */
export const HomeWidgets: React.FC<HomeWidgetsProps> = ({
    tasks, harvests, session, conversations, focus, refreshKey = 0,
    onNavigate, onLogPlantIssue, onSelectConversation, onCompleteTask, onFocusComposer, onEditingChange,
}) => {
    const { user, profile, applyProfile } = useAuth();
    const billing = useBilling();
    const access = useMemo(() => ({
        role: profile?.role ?? user?.role,
        departments: profile?.departments ?? user?.departments ?? [],
    }), [profile?.role, profile?.departments, user?.role, user?.departments]);

    // Refresh on tab focus (throttled) and on the App's refresh key; no polling.
    const [focusTick, setFocusTick] = useState(0);
    const lastFocus = useRef(Date.now());
    useEffect(() => {
        const onFocus = () => {
            if (document.visibilityState === 'hidden') return;
            if (Date.now() - lastFocus.current < FOCUS_REFRESH_MS) return;
            lastFocus.current = Date.now();
            setFocusTick(t => t + 1);
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onFocus);
        return () => {
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onFocus);
        };
    }, []);
    const reloadKey = `${refreshKey}:${focusTick}`;

    // Company-level availability flags. Metrc needs one read; billing is already in context.
    const [metrcConnected, setMetrcConnected] = useState(false);
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const status = await apiService.getMetrcConnection();
                if (!cancelled) setMetrcConnected(!!status?.connected);
            } catch { if (!cancelled) setMetrcConnected(false); }
        })();
        return () => { cancelled = true; };
    }, [reloadKey]);
    const flags = useMemo<HomeWidgetFlags>(() => ({
        extractionEnabled: ff.extractionWorkspace,
        metrcConnected,
        billingSelfServe: billing.status?.billingMode === 'self_serve',
    }), [metrcConnected, billing.status?.billingMode]);

    const home = useHomeLayout({ profile, access, focus, flags, applyProfile });
    const { editing, begin, cancel, done } = home;
    useEffect(() => { onEditingChange?.(editing); }, [editing, onEditingChange]);
    useEffect(() => () => onEditingChange?.(false), [onEditingChange]);

    const [catalogueOpen, setCatalogueOpen] = useState(false);
    const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.innerWidth >= CATALOGUE_SIDE_BY_SIDE_PX);
    useEffect(() => {
        const onResize = () => setWide(window.innerWidth >= CATALOGUE_SIDE_BY_SIDE_PX);
        window.addEventListener('resize', onResize);
        return () => window.removeEventListener('resize', onResize);
    }, []);
    const startEditing = () => { begin(); setCatalogueOpen(wide); };
    useEffect(() => { if (!editing) setCatalogueOpen(false); }, [editing]);
    useEffect(() => {
        if (!editing) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (catalogueOpen && !wide) setCatalogueOpen(false); else cancel(); } };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [editing, catalogueOpen, wide, cancel]);

    const ctx = useMemo<WidgetContext>(() => ({
        tasks, harvests, session, conversations, access, flags,
        billing: billing.status ?? null,
        openConversation: onSelectConversation,
        completeTask: onCompleteTask,
    }), [tasks, harvests, session, conversations, access, flags, billing.status, onSelectConversation, onCompleteTask]);

    const navigate = useCallback((action: WidgetAction) => {
        if (action.view === 'log-plant-issue') {
            if (onLogPlantIssue) onLogPlantIssue();
            else { requestViewSelection({ view: 'plant-map', mode: 'map' }); onNavigate('plant-map'); }
            return;
        }
        if (action.view === 'ai') { onFocusComposer?.(); return; }
        const { label: _label, ...selection } = action;
        requestViewSelection(selection);
        onNavigate(selection.view);
    }, [onLogPlantIssue, onNavigate, onFocusComposer]);

    const placed = useMemo(() => new Set(home.layout.map(w => w.id)), [home.layout]);
    const catalogue = editing && catalogueOpen && (
        <WidgetCatalogue available={home.available} placed={placed} onAdd={home.add} onClose={() => setCatalogueOpen(false)} drawer={!wide} />
    );

    if (!editing && home.layout.length === 0 && !home.canCustomize) return null;

    return (
        <div className={`hw-home${editing ? ' is-edit' : ''}${editing && catalogueOpen && wide ? ' has-catalogue' : ''}`}>
            <div className="hw-main">
                {editing ? (
                    <div className="hw-editbar" role="region" aria-label="Customizing your home">
                        <SlidersHorizontal size={15} aria-hidden="true" className="hw-editbar-icon" />
                        <span className="hw-editbar-title">Customizing your home</span>
                        <span className="hw-editbar-hint">Drag to reorder · × to remove</span>
                        {home.error && <span className="hw-editbar-error" role="alert">{home.error}</span>}
                        <button type="button" className="hw-editbar-reset" onClick={home.reset} disabled={home.isDefault || home.saving}>
                            Reset to {home.defaultLabel} default
                        </button>
                        <button type="button" className="hw-button-primary" onClick={() => void done()} disabled={home.saving}>
                            {home.saving ? 'Saving…' : 'Done'}
                        </button>
                    </div>
                ) : (
                    /* HomeGreeting (sibling PR) mounts above this row in AIHome; this row only carries Customize. */
                    home.canCustomize && (
                        <div className="hw-topbar">
                            <button type="button" className="hw-customize" onClick={startEditing}>
                                <SlidersHorizontal size={13} aria-hidden="true" /> Customize
                            </button>
                        </div>
                    )
                )}
                <WidgetGrid
                    layout={home.layout}
                    ctx={ctx}
                    reloadKey={reloadKey}
                    edit={editing}
                    onNavigate={navigate}
                    onMove={home.move}
                    onRemove={home.remove}
                    onAdd={() => setCatalogueOpen(true)}
                />
                {!editing && home.layout.length === 0 && (
                    <p className="hw-empty-home">Your home is empty. <button type="button" className="hw-link" onClick={startEditing}>Add a widget</button></p>
                )}
            </div>
            {catalogue}
            {editing && catalogueOpen && !wide && <button type="button" className="hw-backdrop" aria-label="Close widget catalogue" onClick={() => setCatalogueOpen(false)} />}
        </div>
    );
};
