import { useCallback, useEffect, useMemo, useState } from 'react';
import {
    availableHomeWidgets, defaultHomeWidgets, HOME_WIDGET_SIZES,
    type Access, type Focus, type HomeWidgetFlags, type HomeWidgetId, type HomeWidgetLayout,
} from '../../../shared/workspace';
import { homeDefaultLabel, resolveHomeLayout, sameLayout } from '../../../shared/homeWidgets';
import { apiService } from '../../services/apiService';
import type { UserProfile } from '../../types/definitions';

export interface HomeLayoutOptions {
    profile: UserProfile | null;
    access: Access;
    focus: Focus;
    flags: HomeWidgetFlags;
    /** Push the saved profile back into auth context so a reload isn't needed. */
    applyProfile?: (profile: UserProfile) => void;
}

/**
 * The home layout and its edit session. What shows is the saved layout
 * trimmed to the person's access, or their focus default; editing works on a
 * draft that Done persists through `manage-profile` (null when the draft is
 * the default again, so future default changes reach them).
 */
export function useHomeLayout({ profile, access, focus, flags, applyProfile }: HomeLayoutOptions) {
    const available = useMemo(() => availableHomeWidgets(access, flags), [access, flags]);
    const defaults = useMemo(() => defaultHomeWidgets(focus, available), [focus, available]);
    const saved = profile?.homeWidgets ?? null;
    const resolved = useMemo(() => resolveHomeLayout(saved, focus, available), [saved, focus, available]);

    const [draft, setDraft] = useState<HomeWidgetLayout | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const editing = draft !== null;

    // A profile refresh mid-edit (another tab saved) shouldn't silently discard the draft,
    // but a sign-out should.
    useEffect(() => { if (!profile) setDraft(null); }, [profile]);

    const layout = draft ?? resolved.layout;
    /** Server predates migration 077 or the profile hasn't loaded: show defaults, hide Customize. */
    const canCustomize = !!profile && 'homeWidgets' in profile;

    const begin = useCallback(() => { setError(null); setDraft(resolved.layout); }, [resolved.layout]);
    const cancel = useCallback(() => { setDraft(null); setError(null); }, []);

    const move = useCallback((from: number, to: number) => setDraft(d => {
        if (!d || from === to || from < 0 || to < 0 || from >= d.length || to >= d.length) return d;
        const next = [...d];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        return next;
    }), []);
    const remove = useCallback((id: HomeWidgetId) => setDraft(d => d ? d.filter(w => w.id !== id) : d), []);
    const add = useCallback((id: HomeWidgetId) => setDraft(d => {
        if (!d || d.some(w => w.id === id) || !available.includes(id)) return d;
        return [...d, { id, size: HOME_WIDGET_SIZES[id] }];
    }), [available]);
    const reset = useCallback(() => setDraft(defaults), [defaults]);

    const done = useCallback(async () => {
        if (!draft) return;
        const backToDefault = sameLayout(draft, defaults);
        const unchanged = backToDefault ? !resolved.custom : (saved !== null && sameLayout(draft, saved));
        if (unchanged || !canCustomize) { setDraft(null); return; }
        setSaving(true);
        setError(null);
        try {
            const next = await apiService.updateProfile({ homeWidgets: backToDefault ? null : draft });
            applyProfile?.(next);
            setDraft(null);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not save your home.');
        } finally {
            setSaving(false);
        }
    }, [draft, defaults, resolved.custom, saved, canCustomize, applyProfile]);

    return {
        layout,
        available,
        editing,
        saving,
        error,
        canCustomize,
        isDefault: sameLayout(layout, defaults),
        defaultLabel: homeDefaultLabel(focus, access.role),
        begin, cancel, move, remove, add, reset, done,
    };
}

export type HomeLayoutController = ReturnType<typeof useHomeLayout>;
