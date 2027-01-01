/**
 * Which sidebar entries a signed-in person sees. Pure: the sidebar passes its
 * catalogue through `navItemsForRole` and renders what comes back.
 *
 * Roles mirror `netlify/functions/utils/auth.ts` (`Role`); departments mirror
 * `shared/rbac/readMatrix.ts`. Directors and admins always see everything.
 * Everyone else is filtered by department and minimum role, and a technician
 * whose only department is cultivation gets the short grow-floor list
 * (`CULTIVATION_NAV`) so the rail fits a phone and leads with logging.
 */

export type Role = 'admin' | 'director' | 'department_manager' | 'technician';
export type Department = 'cultivation' | 'extraction' | 'post_harvest' | 'trim' | 'procurement' | 'lab' | 'compliance';

export const ROLE_LEVELS: Record<Role, number> = {
    admin: 50,
    director: 40,
    department_manager: 30,
    technician: 10,
};

/** Sidebar entry identity: a view, or a quick action that isn't a view ("Log plant issue", "Pre-roll run"). */
export type NavKey =
    | 'ai' | 'dashboard' | 'reports' | 'harvests' | 'harvest-day' | 'settings' | 'tasks' | 'plant-map'
    | 'packages' | 'extractions' | 'sops' | 'ordering' | 'supplies' | 'team' | 'tag-list'
    | 'log-plant-issue' | 'preroll-run';

export interface NavRule {
    key: NavKey;
    /** `false` hides the entry for everyone (feature flag off). */
    flag?: boolean;
    /** Departments that grant access. Omit for universal access. */
    dept?: Department[];
    /** Minimum role level required. Omit for no role restriction. */
    minRole?: number;
    /**
     * Only on the short grow-floor rail. Directors and everyone else still reach the
     * view another way (Harvest day opens from Harvest), so nothing is lost.
     */
    cultivationOnly?: boolean;
}

export type NavProfile = 'full' | 'cultivation' | 'standard';

/** The short grow-floor rail, in display order. AI home (logo) and Settings sit outside the list. */
export const CULTIVATION_NAV: readonly NavKey[] = ['log-plant-issue', 'plant-map', 'tasks', 'harvest-day'];

const roleLevel = (role: Role): number => ROLE_LEVELS[role] ?? 0;

export function navProfileFor(role: Role, departments: readonly Department[]): NavProfile {
    if (roleLevel(role) >= ROLE_LEVELS.director) return 'full';
    const cultivationOnly = departments.length > 0 && departments.every(d => d === 'cultivation');
    // Managers keep Reports / Ordering; only floor staff get the short list.
    if (role === 'technician' && cultivationOnly) return 'cultivation';
    return 'standard';
}

/** Department + minimum-role check for one entry (the 'standard' and 'full' rules). */
export function canSeeNavItem(item: NavRule, role: Role, departments: readonly Department[]): boolean {
    if (item.flag === false || item.cultivationOnly) return false;
    const level = roleLevel(role);
    if (level >= ROLE_LEVELS.director) return true;
    if (item.minRole && level < item.minRole) return false;
    if (item.dept && item.dept.length > 0) return item.dept.some(d => departments.includes(d));
    return true;
}

/**
 * Filters (and for the cultivation profile, reorders) the sidebar catalogue.
 * Items stay in catalogue order for 'full' and 'standard'.
 */
export function navItemsForRole<T extends NavRule>(items: readonly T[], role: Role, departments: readonly Department[]): T[] {
    const profile = navProfileFor(role, departments);
    if (profile === 'cultivation') {
        return CULTIVATION_NAV
            .map(key => items.find(i => i.key === key))
            .filter((i): i is T => !!i && i.flag !== false);
    }
    return items.filter(i => canSeeNavItem(i, role, departments));
}

/** Whether the quick "Log plant issue" action is offered (sidebar, AI home chip). */
export function canQuickLogPlantIssue(role: Role, departments: readonly Department[]): boolean {
    return canSeeNavItem({ key: 'log-plant-issue', dept: ['cultivation'] }, role, departments);
}

/**
 * Whether the "Pre-roll run" sheet is offered (Packages header, AI home chip).
 * Same departments that see Packages; it does not need the extraction
 * workspace flag or the extraction department on its own.
 */
export function canRunPrerolls(role: Role, departments: readonly Department[]): boolean {
    return canSeeNavItem({ key: 'preroll-run', dept: ['post_harvest', 'extraction', 'lab', 'trim'] }, role, departments);
}

/** Coerce whatever auth hands us (free-form strings) into the typed role/departments. */
export function normalizeRole(role: string | undefined | null): Role {
    return role && role in ROLE_LEVELS ? (role as Role) : 'technician';
}
