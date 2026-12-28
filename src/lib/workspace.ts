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
    'plant-map': { label: 'Plants', icon: Map, action: 'Check room health', detail: 'Spot issues by room and log observations on the map.', prompt: 'Which rooms have active health issues?' },
    harvests: { label: 'Harvest', icon: Sprout, action: 'Run the harvest pipeline', detail: 'Plan cuts, record wet weights and follow batches through drying.', prompt: 'Which harvests are ready for trim?' },
    'harvest-day': { label: 'Harvest day', icon: Scale, action: 'Weigh plants on harvest day', detail: 'Open the weighing station and record each plant as it comes in.', prompt: 'What harvests are active today?' },
    dashboard: { label: 'Trim', icon: Scissors, action: 'Run a trim session', detail: 'Assign trimmers and track output by batch as you weigh.', prompt: 'Start a trim session' },
    packages: { label: 'Packages', icon: Package, action: 'Check package inventory', detail: 'Find lots by tag and review quantities and lab status.', prompt: 'Which packages are waiting on lab results?' },
    extractions: { label: 'Extraction', icon: FlaskConical, action: 'Manage extraction runs', detail: 'Plan runs, follow each step and compare yields.', prompt: 'Show recent extraction yields' },
    sops: { label: 'SOPs', icon: BookOpen, action: 'Find a procedure', detail: 'Look up the steps and equipment for the job at hand.', prompt: 'Schedule a procedure review' },
    ordering: { label: 'Ordering', icon: ShoppingCart, action: 'Build purchase orders', detail: 'Compare vendor products and order by store.', prompt: 'Draft a supplier pricing request' },
    supplies: { label: 'Supplies', icon: Warehouse, action: 'Check stock levels', detail: 'Spot items below par and record what came in.', prompt: 'Schedule a supply count' },
    tasks: { label: 'Tasks', icon: ClipboardList, action: 'Plan the shift', detail: 'Review due dates, assignments and work still open.', prompt: 'What tasks are due today?' },
    reports: { label: 'Reports', icon: BarChart3, action: 'Review facility performance', detail: 'Track trends in output and see where work is slowing down.', prompt: 'Summarize this week’s facility metrics' },
} satisfies Record<ModuleView, { label: string; icon: LucideIcon; action: string; detail: string; prompt: string }>;

export function workflow(view: ModuleView, focus: Focus) {
    const screen = MODULES[view];
    if (view === 'reports' && focus === 'trim') return {
        ...screen, action: 'Review trim performance', detail: 'Compare output and labor hours by trimmer this week.',
        prompt: 'Show this week’s trim report',
    };
    if (view === 'tasks' && focus !== 'operations') return {
        ...screen, action: 'See my tasks', detail: 'Check what’s assigned to you and mark work complete.',
        prompt: 'Which of my tasks are due today?',
    };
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
