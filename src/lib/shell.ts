import { useCallback, useEffect, useSyncExternalStore } from 'react';

/**
 * Sidebar width state for the app shell.
 *
 * The sidebar is a 228px labeled column. It folds to a 64px icon rail when the
 * viewport is under 1100px, when a view asks for the width (`useWideContent`:
 * the Harvest Day cockpit and the plant map's map view), or when the person
 * collapses it by hand (remembered in localStorage).
 */
export type SidebarMode = 'expanded' | 'rail';

export const SIDEBAR_RAIL_QUERY = '(max-width: 1099px)';
const COLLAPSED_KEY = 'neurocann:sidebar-collapsed';

type ShellState = { wide: number; collapsed: boolean };

const readCollapsed = (): boolean => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem(COLLAPSED_KEY) === '1'; } catch { return false; }
};

let state: ShellState = { wide: 0, collapsed: readCollapsed() };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(l => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const getState = () => state;

export function setSidebarCollapsed(collapsed: boolean) {
    state = { ...state, collapsed };
    try { localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0'); } catch { /* memory only */ }
    emit();
}

/** Mount-time hint from a view that needs the width: while `active`, the sidebar is a rail. */
export function useWideContent(active: boolean) {
    useEffect(() => {
        if (!active) return;
        state = { ...state, wide: state.wide + 1 };
        emit();
        return () => {
            state = { ...state, wide: Math.max(0, state.wide - 1) };
            emit();
        };
    }, [active]);
}

const matches = (query: string) =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;

function useMediaQuery(query: string): boolean {
    return useSyncExternalStore(
        useCallback((onChange: () => void) => {
            if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => undefined;
            const mq = window.matchMedia(query);
            mq.addEventListener('change', onChange);
            return () => mq.removeEventListener('change', onChange);
        }, [query]),
        () => matches(query),
        () => false,
    );
}

export function useSidebarMode(): { mode: SidebarMode; forced: boolean; collapsed: boolean; toggle: () => void } {
    const { wide, collapsed } = useSyncExternalStore(subscribe, getState, getState);
    const narrow = useMediaQuery(SIDEBAR_RAIL_QUERY);
    const forced = narrow || wide > 0;
    const mode: SidebarMode = forced || collapsed ? 'rail' : 'expanded';
    const toggle = useCallback(() => setSidebarCollapsed(!state.collapsed), []);
    return { mode, forced, collapsed, toggle };
}

/** Test-only reset. */
export function __resetShellState() {
    state = { wide: 0, collapsed: false };
    emit();
}
