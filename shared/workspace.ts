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

// ── Home widgets ─────────────────────────────────────────────────────────────
// The AI home is a grid of small visualizations. Which ones a person starts
// with follows their focus, exactly like the sidebar shortcuts above; which
// ones they *may* add follows the same module rules, so focus never grants
// access. The chosen layout persists in users.work_preferences (see
// shared/homeWidgets.ts for the column shape).

export const HOME_WIDGET_IDS = [
    'today', 'harvest-pipeline', 'room-health', 'flowering-timeline', 'trim-throughput', 'metrc',
    'watch-list', 'packages', 'upcoming-flips', 'hot-spots', 'yield-by-strain', 'supplies-low',
    'orders-in-flight', 'ai-credits', 'recent-conversations',
] as const;

export type HomeWidgetId = typeof HOME_WIDGET_IDS[number];
export type HomeWidgetSize = 1 | 2;
export type HomeWidgetLayout = Array<{ id: HomeWidgetId; size: HomeWidgetSize }>;

/** Columns a widget spans on the 3-column grid. */
export const HOME_WIDGET_SIZES: Record<HomeWidgetId, HomeWidgetSize> = {
    'today': 1, 'harvest-pipeline': 1, 'room-health': 2, 'flowering-timeline': 2, 'trim-throughput': 1,
    'metrc': 1, 'watch-list': 1, 'packages': 1, 'upcoming-flips': 1, 'hot-spots': 1, 'yield-by-strain': 1,
    'supplies-low': 1, 'orders-in-flight': 1, 'ai-credits': 1, 'recent-conversations': 1,
};

/** Facility capabilities a widget may additionally depend on. */
export type HomeWidgetFlags = {
    extractionEnabled?: boolean;
    /** The company has Metrc credentials (its own connection or the deploy key). */
    metrcConnected?: boolean;
    /** The company pays for its own workspace, so credits are a real balance. */
    billingSelfServe?: boolean;
};

type WidgetRule = {
    /** The module whose sidebar rule gates the widget; null = everyone. */
    module: ModuleView | null;
    /** Extra gates beyond the module rule. */
    needs?: Array<'metrc' | 'billing' | 'privileged' | 'compliance'>;
};

const WIDGET_RULES: Record<HomeWidgetId, WidgetRule> = {
    'today': { module: 'tasks' },
    'harvest-pipeline': { module: 'harvests' },
    'room-health': { module: 'plant-map' },
    'flowering-timeline': { module: 'plant-map' },
    'trim-throughput': { module: 'dashboard' },
    'metrc': { module: null, needs: ['metrc', 'compliance'] },
    'watch-list': { module: 'plant-map' },
    'packages': { module: 'packages' },
    'upcoming-flips': { module: 'plant-map' },
    'hot-spots': { module: 'plant-map' },
    'yield-by-strain': { module: 'reports' },
    'supplies-low': { module: 'supplies' },
    'orders-in-flight': { module: 'ordering' },
    'ai-credits': { module: null, needs: ['billing', 'privileged'] },
    'recent-conversations': { module: null },
};

/** Widgets this person may put on their home, in catalogue order. */
export function availableHomeWidgets(access: Access, flags: HomeWidgetFlags = {}): HomeWidgetId[] {
    const modules = availableModules(access, flags.extractionEnabled ?? false);
    const privileged = isPrivilegedRole(access.role);
    const compliance = privileged || (access.departments ?? []).includes('compliance');
    return HOME_WIDGET_IDS.filter(id => {
        const rule = WIDGET_RULES[id];
        if (rule.module && !modules.includes(rule.module)) return false;
        for (const need of rule.needs ?? []) {
            if (need === 'metrc' && !flags.metrcConnected) return false;
            if (need === 'billing' && !flags.billingSelfServe) return false;
            if (need === 'privileged' && !privileged) return false;
            if (need === 'compliance' && !compliance) return false;
        }
        return true;
    });
}

// The first layout a person sees, by focus. Director (operations) is the
// reference layout from the design brief; the others lead with their module.
export const DEFAULT_HOME_WIDGETS: Record<Focus, readonly HomeWidgetId[]> = {
    operations: ['room-health', 'today', 'harvest-pipeline', 'trim-throughput', 'metrc'],
    cultivation: ['room-health', 'today', 'watch-list', 'flowering-timeline', 'upcoming-flips'],
    harvest: ['harvest-pipeline', 'today', 'packages', 'flowering-timeline', 'trim-throughput'],
    trim: ['trim-throughput', 'today', 'harvest-pipeline'],
    lab: ['packages', 'today', 'harvest-pipeline', 'supplies-low'],
    inventory: ['packages', 'metrc', 'today', 'harvest-pipeline', 'orders-in-flight'],
    procurement: ['supplies-low', 'orders-in-flight', 'today'],
    crew: ['today', 'watch-list', 'recent-conversations'],
};

/** The focus default, minus anything this person can't see. Never empty: `today` is always allowed. */
export function defaultHomeWidgets(focus: Focus, available: readonly HomeWidgetId[]): HomeWidgetLayout {
    const allowed = new Set(available);
    const ids = DEFAULT_HOME_WIDGETS[focus].filter(id => allowed.has(id));
    if (!ids.length && allowed.has('today')) ids.push('today');
    return ids.map(id => ({ id, size: HOME_WIDGET_SIZES[id] }));
}
