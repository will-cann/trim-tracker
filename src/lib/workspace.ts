import {
    BarChart3, BookOpen, ClipboardList, FlaskConical, Map, Package,
    Scale, Scissors, ShoppingCart, Sprout, Warehouse, type LucideIcon,
} from 'lucide-react';
import {
    availableModules, isWorkspace, shortcuts, type Access, type Focus, type HomeView, type ModuleView,
} from '../../shared/workspace';
import type { UserProfile } from '../types/definitions';
import { ff } from '../utils/featureFlags';

export const MODULES = {
    'plant-map': { label: 'Plants', icon: Map, prompt: 'Which rooms have active health issues?' },
    harvests: { label: 'Harvest', icon: Sprout, prompt: 'Which harvests are ready for trim?' },
    'harvest-day': { label: 'Harvest day', icon: Scale, prompt: 'What harvests are active today?' },
    dashboard: { label: 'Trim', icon: Scissors, prompt: 'Start a trim session' },
    packages: { label: 'Packages', icon: Package, prompt: 'Which packages are waiting on lab results?' },
    extractions: { label: 'Extraction', icon: FlaskConical, prompt: 'Show recent extraction yields' },
    sops: { label: 'SOPs', icon: BookOpen, prompt: 'Schedule a procedure review' },
    ordering: { label: 'Ordering', icon: ShoppingCart, prompt: 'Draft a supplier pricing request' },
    supplies: { label: 'Supplies', icon: Warehouse, prompt: 'Schedule a supply count' },
    tasks: { label: 'Tasks', icon: ClipboardList, prompt: 'What tasks are due today?' },
    reports: { label: 'Reports', icon: BarChart3, prompt: 'Summarize this week’s facility metrics' },
} satisfies Record<ModuleView, { label: string; icon: LucideIcon; prompt: string }>;

export function workflow(view: ModuleView, focus: Focus) {
    const screen = MODULES[view];
    if (view === 'reports' && focus === 'trim') return { ...screen, prompt: 'Show this week’s trim report' };
    if (view === 'tasks' && focus !== 'operations') return { ...screen, prompt: 'Which of my tasks are due today?' };
    return screen;
}

export const visibleModule = (view: ModuleView, access: Access) =>
    availableModules(access, ff.extractionWorkspace).includes(view);

export function workspaceFor(access: Access, focus: Focus, preferred?: HomeView) {
    const defaults = shortcuts(focus, access, ff.extractionWorkspace);
    // A new department can add a higher-priority module; keep an explicit
    // choice first unless it is no longer available.
    const pins = preferred && preferred !== 'ai' && visibleModule(preferred, access)
        ? [preferred, ...defaults.filter(view => view !== preferred)].slice(0, 3)
        : defaults;
    return { focus, pins, home: preferred === 'ai' ? 'ai' as const : pins[0] };
}

export type PersonalWorkspace = ReturnType<typeof workspaceFor>;

export function savedWorkspace(profile?: UserProfile | null) {
    const prefs = profile?.workPreferences;
    return profile && isWorkspace(prefs) ? workspaceFor(profile, prefs.focus, prefs.home) : null;
}

export function railViews(access: Access, pins: ModuleView[] = []): ModuleView[] {
    const all = availableModules(access, ff.extractionWorkspace);
    return [...new Set([...pins.filter(view => all.includes(view)), ...all])];
}
