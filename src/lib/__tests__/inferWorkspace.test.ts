import { describe, expect, it, vi } from 'vitest';
import type { UserProfile } from '../../types/definitions';
import { inferWorkspace } from '../inferWorkspace';
import { railViews } from '../workspace';

const flags = vi.hoisted(() => ({ extractionWorkspace: false }));
vi.mock('../../utils/featureFlags', () => ({ ff: flags }));

const profile: UserProfile = {
    userId: 'member', name: null, displayName: null, title: null, avatarUrl: null,
    email: 'member@example.test', role: 'technician', company: { id: 'facility', name: 'Grow Lab' },
    editable: true, canEditCompany: false,
};

describe('inferWorkspace', () => {
    it.each([
        ['cultivation', 'cultivation', 'plant-map'],
        ['post_harvest', 'harvest', 'packages'],
        ['trim', 'trim', 'dashboard'],
        ['extraction', 'lab', 'packages'],
        ['lab', 'lab', 'packages'],
        ['compliance', 'inventory', 'sops'],
        ['procurement', 'procurement', 'supplies'],
    ])('prioritizes a single %s assignment over title and activity', (dept, focus, home) => {
        const member = { ...profile, departments: [dept], title: 'Owner' };
        const inferred = inferWorkspace(member, { assignedTaskCount: 1, activeTrim: true });
        expect(inferred).toEqual({ focus, home, confident: true });
        expect(railViews(member)).toContain(home);
    });

    it('respects the short grow-floor rail, even with a conflicting title', () => {
        const grower = { ...profile, departments: ['cultivation'], title: 'Harvest lead' };
        expect(railViews(grower)).toEqual(['plant-map', 'tasks', 'harvest-day']);
        expect(inferWorkspace(grower).home).toBe('plant-map');
    });

    it('collapses related assignments and respects extraction access and the feature flag', () => {
        const member = { ...profile, departments: ['lab', 'extraction'] };
        expect(inferWorkspace(member)).toEqual({ focus: 'lab', home: 'packages', confident: true });
        flags.extractionWorkspace = true;
        try {
            expect(inferWorkspace(member).home).toBe('extractions');
            expect(inferWorkspace({ ...profile, departments: ['lab'] }).home).toBe('packages');
        } finally {
            flags.extractionWorkspace = false;
        }
    });

    it.each([
        ['Head Grower', 'cultivation', 'plant-map'],
        ['Director of Cultivation Operations', 'cultivation', 'plant-map'],
        ['POST-HARVEST Lead', 'harvest', 'harvests'],
        ['Trimmer', 'trim', 'dashboard'],
        ['Extraction technician', 'lab', 'packages'],
        ['Compliance lead', 'inventory', 'packages'],
        ['Senior buyer', 'procurement', 'ordering'],
        ['Operations Manager', 'operations', 'reports'],
    ])('uses a specific title (%s) ahead of activity when access is broad', (title, focus, home) => {
        const member = { ...profile, role: 'admin', departments: ['trim', 'lab'], title };
        expect(inferWorkspace(member, { activeTrim: true, assignedTaskCount: 2 }))
            .toEqual({ focus, home, confident: true });
    });

    it.each([null, 'Admin', 'Director', 'Technician', 'Collaborator', 'Harvest & Trim Lead'])(
        'does not assume a specialty from a broad grant, facility data or ambiguous title (%s)', title => {
            const member = { ...profile, role: 'admin', canEditCompany: true, title };
            expect(inferWorkspace(member, { activeTrim: true, hasPlants: true, hasHarvests: true }))
                .toEqual(inferWorkspace(member));
            expect(inferWorkspace(member).confident).toBe(false);
        },
    );

    it('uses individual tasks before a company session, which only breaks ties for assigned trim staff', () => {
        const member = { ...profile, departments: ['cultivation', 'trim'] };
        expect(inferWorkspace(member, { activeTrim: true, assignedTaskCount: 2 }))
            .toEqual({ focus: 'crew', home: 'tasks', confident: true });
        expect(inferWorkspace(member, { activeTrim: true, assignedTaskCount: 0 }))
            .toEqual({ focus: 'trim', home: 'dashboard', confident: true });
        expect(inferWorkspace({ ...profile, departments: ['unknown'] }, { activeTrim: true }))
            .toEqual({ focus: 'crew', home: 'tasks', confident: false });
    });

    it('uses standing facility data only as a weak hint within assigned departments', () => {
        const member = { ...profile, departments: ['cultivation', 'post_harvest'] };
        expect(inferWorkspace(member, { hasPlants: true }))
            .toEqual({ focus: 'cultivation', home: 'plant-map', confident: false });
        expect(inferWorkspace(member, { hasHarvests: true }))
            .toEqual({ focus: 'harvest', home: 'harvests', confident: false });
        const both = { hasPlants: true, hasHarvests: true };
        expect(inferWorkspace(member, both)).toEqual(inferWorkspace(member));
        expect(inferWorkspace(member)).toEqual(inferWorkspace({ ...member, departments: ['post_harvest', 'cultivation'] }));
    });
});
