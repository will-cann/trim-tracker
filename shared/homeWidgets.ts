import {
    defaultHomeWidgets, FOCUSES, HOME_WIDGET_IDS, HOME_WIDGET_SIZES, isWorkspace,
    type Focus, type HomeWidgetId, type HomeWidgetLayout, type WorkPreferences,
} from './workspace';
import { isPrivilegedRole } from './rbac/readMatrix';

/**
 * Home widget layout: how it is validated, merged with a person's access and
 * stored in `users.work_preferences` (migration 077, no new column).
 *
 * Column shapes, all normalised by `splitWorkPreferences`:
 *   null                                    → undecided, default layout
 *   "skipped"                               → skipped setup, default layout
 *   { focus, home }                         → chosen workspace, default layout
 *   { focus, home, widgets: [...] }         → chosen workspace, saved layout
 *   { skipped: true, widgets: [...] }       → skipped setup, saved layout
 *   { widgets: [...] }                      → undecided, saved layout
 *
 * `workPreferences` therefore keeps its pre-widget meaning for every reader;
 * the layout rides alongside and is dropped silently when it can't be read.
 */

export type HomeWidgetsPatch = HomeWidgetLayout | null;

const isId = (v: unknown): v is HomeWidgetId => typeof v === 'string' && (HOME_WIDGET_IDS as readonly string[]).includes(v);

/** A saved layout, with unknown ids and duplicates dropped; null when there is no usable list. */
export function parseHomeWidgetLayout(value: unknown): HomeWidgetLayout | null {
    if (!Array.isArray(value)) return null;
    const seen = new Set<HomeWidgetId>();
    const out: HomeWidgetLayout = [];
    for (const item of value) {
        const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : item;
        if (!isId(id) || seen.has(id)) continue;
        seen.add(id);
        const size = item && typeof item === 'object' ? (item as { size?: unknown }).size : undefined;
        out.push({ id, size: size === 1 || size === 2 ? size : HOME_WIDGET_SIZES[id] });
    }
    return out;
}

/**
 * What the home shows: the saved layout trimmed to what this person may see
 * today, or the focus default when nothing was saved (or nothing survived).
 */
export function resolveHomeLayout(
    saved: HomeWidgetLayout | null | undefined,
    focus: Focus,
    available: readonly HomeWidgetId[],
): { layout: HomeWidgetLayout; custom: boolean } {
    const allowed = new Set(available);
    if (saved) {
        const layout = saved.filter(w => allowed.has(w.id));
        if (layout.length || saved.length === 0) return { layout, custom: true };
    }
    return { layout: defaultHomeWidgets(focus, available), custom: false };
}

export function sameLayout(a: HomeWidgetLayout, b: HomeWidgetLayout): boolean {
    return a.length === b.length && a.every((w, i) => w.id === b[i].id && w.size === b[i].size);
}

/** "Reset to Director default" — the name a person recognises their default by. */
export function homeDefaultLabel(focus: Focus, role?: string | null): string {
    if (role === 'admin') return 'Admin';
    if (isPrivilegedRole(role)) return 'Director';
    return FOCUSES[focus].label;
}

/** The raw jsonb column → the two things the app reads from it. */
export function splitWorkPreferences(raw: unknown): { workPreferences: WorkPreferences | null; homeWidgets: HomeWidgetLayout | null } {
    if (raw === 'skipped') return { workPreferences: 'skipped', homeWidgets: null };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { workPreferences: null, homeWidgets: null };
    const obj = raw as Record<string, unknown>;
    const homeWidgets = parseHomeWidgetLayout(obj.widgets);
    if (isWorkspace(obj)) return { workPreferences: { focus: obj.focus, home: obj.home }, homeWidgets };
    if (obj.skipped === true) return { workPreferences: 'skipped', homeWidgets };
    return { workPreferences: null, homeWidgets };
}

/**
 * The column value after a write. Either side of the pair may change on its
 * own: saving a workspace keeps the layout, saving a layout keeps the workspace.
 */
export function mergeWorkPreferences(
    raw: unknown,
    patch: { workPreferences?: WorkPreferences; homeWidgets?: HomeWidgetsPatch },
): unknown {
    const current = splitWorkPreferences(raw);
    const workPreferences = patch.workPreferences !== undefined ? patch.workPreferences : current.workPreferences;
    const homeWidgets = patch.homeWidgets !== undefined ? patch.homeWidgets : current.homeWidgets;
    const widgets = homeWidgets ? { widgets: homeWidgets.map(w => ({ id: w.id, size: w.size })) } : {};
    if (workPreferences === 'skipped') return homeWidgets ? { skipped: true, ...widgets } : 'skipped';
    if (workPreferences) return { focus: workPreferences.focus, home: workPreferences.home, ...widgets };
    return homeWidgets ? widgets : null;
}
