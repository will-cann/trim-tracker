import { suggestedFocus, type Focus, type Workspace } from '../../shared/workspace';
import type { UserProfile } from '../types/definitions';
import { workspaceFor } from './workspace';

export interface WorkspaceSignals {
    /** Open work assigned to this user by ID, not the facility's pending count. */
    assignedTaskCount?: number;
    /** These three signals describe the facility, not the signed-in person. */
    activeTrim?: boolean;
    hasPlants?: boolean;
    hasHarvests?: boolean;
}

const specialties: [Focus, RegExp][] = [
    ['cultivation', /\b(cultivation|cultivator|grower|grow|horticulturist)\b/i],
    ['harvest', /\b(post[- ]?harvest|harvest|harvester|drying|curing)\b/i],
    ['trim', /\b(trim|trimmer|trimming)\b/i],
    ['lab', /\b(extraction|extractor|lab|laboratory)\b/i],
    ['inventory', /\b(packaging|packager|inventory|compliance|metrc)\b/i],
    ['procurement', /\b(procurement|purchasing|buyer|supplies)\b/i],
];

function titleFocus(title: string | null): Focus | undefined {
    if (!title) return;
    // Prefer a specialty to a general title ("Director of Cultivation Operations").
    // A title spanning two specialties doesn't settle which one to start in.
    const matches = specialties.filter(([, pattern]) => pattern.test(title));
    if (matches.length === 1) return matches[0][0];
    if (!matches.length && /\b(owner|founder|ceo|coo|operations|general manager)\b/i.test(title)) {
        return 'operations';
    }
}

/**
 * Predict a Home shortcut, not an authorization role. The caller decides
 * whether to save it; a skipped account can still use a suggestion in memory.
 */
export function inferWorkspace(profile: UserProfile, signals: WorkspaceSignals = {}): Workspace & { confident: boolean } {
    function result(focus: Focus, confident: boolean) {
        const { home } = workspaceFor(profile, focus);
        return { focus, home, confident };
    }

    // Reuse the shared mapping one department at a time so order isn't a vote.
    // Unknown departments fall back to crew; extraction and lab share one focus.
    const assigned = new Set((profile.departments ?? []).map(dept => suggestedFocus({ departments: [dept] })));
    assigned.delete('crew');
    if (assigned.size === 1) return result([...assigned][0], true);

    const title = titleFocus(profile.title);
    if (title) return result(title, true);
    if ((signals.assignedTaskCount ?? 0) > 0) return result('crew', true);
    if (signals.activeTrim && assigned.has('trim')) return result('trim', true);

    // Standing inventory is weaker than an active session. It may preselect
    // an assigned specialty, but shouldn't decide for the person.
    const plants = signals.hasPlants && assigned.has('cultivation');
    const harvests = signals.hasHarvests && assigned.has('harvest');
    if (plants && !harvests) return result('cultivation', false);
    if (harvests && !plants) return result('harvest', false);

    // Admin is also the default for new accounts, not evidence of actual work.
    return result(suggestedFocus({ role: profile.role }), false);
}
