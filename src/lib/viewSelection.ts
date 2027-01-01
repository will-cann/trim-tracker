/**
 * One-shot "open this view with that thing selected" requests.
 *
 * The app has no router: views switch through `onViewChange(view)` and each
 * view owns its own selection state. Home widgets (and anything else that
 * wants to land a person on a bench, a harvest or a Settings section) write a
 * request here right before changing the view; the destination consumes it
 * once when it mounts. Nothing is kept past that, so a reload lands on the
 * view's own default.
 */

import { requestSettingsSection, type SettingsSection } from '../components/settings/SettingsNav';

export type PlantMapSelection = {
    roomId?: string;
    /** Cell to select (0-indexed); with `log`, the health log opens on it. */
    row?: number;
    col?: number;
    log?: boolean;
    mode?: 'cards' | 'table' | 'map' | 'schedule' | 'calendar';
};

export type DashboardSelection = { harvestId?: string };
export type SettingsSelection = { section: SettingsSection };

export type ViewSelection =
    | ({ view: 'plant-map' } & PlantMapSelection)
    | ({ view: 'dashboard' } & DashboardSelection)
    | ({ view: 'settings' } & SettingsSelection)
    | { view: string };

const key = (view: string) => `neurocann.viewSelection:${view}`;

/** Record what the next mount of `view` should select. Safe without storage. */
export function requestViewSelection(selection: ViewSelection): void {
    try {
        if (selection.view === 'settings') {
            requestSettingsSection((selection as SettingsSelection).section);
            return;
        }
        if (selection.view === 'plant-map') {
            const s = selection as PlantMapSelection;
            // The map and the dashboard already read these two on mount.
            if (s.mode) sessionStorage.setItem('viewMode_plant-map', s.mode);
            if (s.roomId) sessionStorage.setItem('plantMap.room', s.roomId);
        }
        const { view, ...rest } = selection;
        if (Object.keys(rest).length) sessionStorage.setItem(key(view), JSON.stringify(rest));
        else sessionStorage.removeItem(key(view));
    } catch { /* Storage disabled: the view opens on its default. */ }
}

/** The pending request for `view`, removed as it is read. */
export function consumeViewSelection<T extends object>(view: string): T | null {
    try {
        const raw = sessionStorage.getItem(key(view));
        if (raw === null) return null;
        sessionStorage.removeItem(key(view));
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed as T : null;
    } catch {
        return null;
    }
}
