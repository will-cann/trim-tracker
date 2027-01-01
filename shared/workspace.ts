import { isPrivilegedRole } from './rbac/readMatrix';
import { navItemsForRole, normalizeRole, ROLE_LEVELS, type Department, type NavRule } from './rbac/navForRole';

// A focus describes a person's work, never their authorization level.
// Order is the priority for the first three shortcuts on their rail.
export const FOCUSES = {
    operations: { label: 'Owner & operations', views: ['reports', 'tasks', 'harvests'] },
    cultivation: { label: 'Cultivation', views: ['plant-map', 'harvests', 'tasks'] },
    harvest: { label: 'Harvest & drying', views: ['harvests', 'packages', 'dashboard', 'tasks'] },
    trim: { label: 'Trim', views: ['dashboard', 'reports', 'tasks'] },
    lab: { label: 'Extraction & lab', views: ['extractions', 'packages', 'sops', 'supplies'] },
    inventory: { label: 'Packaging & compliance', views: ['packages', 'reports', 'sops', 'tasks'] },
    procurement: { label: 'Purchasing & supplies', views: ['ordering', 'supplies', 'tasks'] },
    crew: { label: 'Floor crew', views: ['tasks', 'sops', 'supplies'] },
} as const;

export type Focus = keyof typeof FOCUSES;
export type ModuleView = typeof FOCUSES[Focus]['views'][number] | 'harvest-day';
export type HomeView = ModuleView | 'ai';
export type Workspace = { focus: Focus; home: HomeView };
export type WorkPreferences = Workspace | 'skipped';
export type Access = { role?: string; departments?: readonly string[] };

// Sidebar groups, in display order. Role filtering never looks at the group.
export const NAV_GROUPS = ['Grow', 'Product', 'Operate', 'Insight'] as const;
export type NavGroup = typeof NAV_GROUPS[number];

// Catalogue order is the default rail (grouped, then in this order). The
// quick-log action isn't a start screen.
const rules: (NavRule & { key: ModuleView; group: NavGroup })[] = [
    { key: 'plant-map', dept: ['cultivation'], group: 'Grow' },
    { key: 'harvests', dept: ['cultivation'], group: 'Grow' },
    { key: 'harvest-day', dept: ['cultivation'], cultivationOnly: true, group: 'Grow' },
    { key: 'dashboard', dept: ['trim'], group: 'Grow' },
    { key: 'packages', dept: ['post_harvest', 'extraction', 'lab'], group: 'Product' },
    { key: 'extractions', dept: ['extraction'], group: 'Product' },
    { key: 'tasks', group: 'Operate' },
    { key: 'ordering', dept: ['procurement'], minRole: ROLE_LEVELS.department_manager, group: 'Operate' },
    { key: 'supplies', group: 'Operate' },
    { key: 'sops', group: 'Operate' },
    { key: 'reports', minRole: ROLE_LEVELS.department_manager, group: 'Insight' },
];

export const navGroupOf = (view: ModuleView): NavGroup => rules.find(rule => rule.key === view)!.group;

/** Views bucketed by sidebar group, keeping the catalogue order; empty groups are dropped. */
export function groupModules(views: readonly ModuleView[]): { group: NavGroup; views: ModuleView[] }[] {
    return NAV_GROUPS
        .map(group => ({ group, views: views.filter(view => navGroupOf(view) === group) }))
        .filter(entry => entry.views.length > 0);
}

export function availableModules(access: Access, extractionEnabled: boolean): ModuleView[] {
    return navItemsForRole(rules, normalizeRole(access.role), (access.departments ?? []) as Department[])
        .map(item => item.key).filter(view => view !== 'extractions' || extractionEnabled);
}

export function canOpen(view: HomeView, access: Access): boolean {
    const modules = availableModules(access, true);
    return view === 'ai' || modules.includes(view) || (view === 'harvest-day' && modules.includes('harvests'));
}

export function suggestedFocus({ role, departments }: Access): Focus {
    for (const dept of departments ?? []) {
        switch (dept) {
            case 'cultivation': return 'cultivation';
            case 'post_harvest': return 'harvest';
            case 'trim': return 'trim';
            case 'lab':
            case 'extraction': return 'lab';
            case 'compliance': return 'inventory';
            case 'procurement': return 'procurement';
        }
    }
    return isPrivilegedRole(role) ? 'operations' : 'crew';
}

export function shortcuts(focus: Focus, access: Access, extractionEnabled: boolean): ModuleView[] {
    const available = availableModules(access, extractionEnabled);
    // Cultivation-only technicians have three screens plus the quick-log action.
    if (available.includes('harvest-day')) return available;
    const views = new Set<ModuleView>([...FOCUSES[focus].views, ...FOCUSES.crew.views]);
    return [...views].filter(view => available.includes(view)).slice(0, 3);
}

export function isWorkspace(value: unknown): value is Workspace {
    if (!value || typeof value !== 'object') return false;
    const { focus, home } = value as Workspace;
    return typeof focus === 'string' && Object.hasOwn(FOCUSES, focus)
        && (home === 'ai' || home === 'harvest-day' || home === 'plant-map'
            || [...FOCUSES[focus].views, ...FOCUSES.crew.views].includes(home));
}
