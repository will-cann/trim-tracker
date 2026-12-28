import { describe, it, expect } from 'vitest';
import {
    CULTIVATION_NAV,
    ROLE_LEVELS,
    canQuickLogPlantIssue,
    canSeeNavItem,
    navItemsForRole,
    navProfileFor,
    normalizeRole,
    type NavRule,
} from '../navForRole';

/** Mirrors the sidebar catalogue's rules (without icons/labels). */
const CATALOGUE: NavRule[] = [
    { key: 'log-plant-issue', dept: ['cultivation'] },
    { key: 'plant-map', dept: ['cultivation'] },
    { key: 'harvests', dept: ['cultivation'] },
    { key: 'harvest-day', dept: ['cultivation'], cultivationOnly: true },
    { key: 'dashboard', dept: ['trim'] },
    { key: 'packages', dept: ['post_harvest', 'extraction', 'lab'] },
    { key: 'extractions', flag: false, dept: ['extraction'] },
    { key: 'sops' },
    { key: 'ordering', dept: ['procurement'], minRole: ROLE_LEVELS.department_manager },
    { key: 'supplies' },
    { key: 'tasks' },
    { key: 'reports', minRole: ROLE_LEVELS.department_manager },
];

const keys = (items: NavRule[]) => items.map(i => i.key);

describe('navProfileFor', () => {
    it('gives admins and directors the full rail regardless of departments', () => {
        expect(navProfileFor('admin', [])).toBe('full');
        expect(navProfileFor('director', ['cultivation'])).toBe('full');
    });

    it('gives a cultivation-only technician the short grow-floor rail', () => {
        expect(navProfileFor('technician', ['cultivation'])).toBe('cultivation');
    });

    it('keeps managers and multi-department or department-less staff on the standard rail', () => {
        expect(navProfileFor('department_manager', ['cultivation'])).toBe('standard');
        expect(navProfileFor('technician', ['cultivation', 'trim'])).toBe('standard');
        expect(navProfileFor('technician', [])).toBe('standard');
    });
});

describe('navItemsForRole', () => {
    it('directors see everything except flagged-off and cultivation-only shortcuts', () => {
        expect(keys(navItemsForRole(CATALOGUE, 'director', []))).toEqual([
            'log-plant-issue', 'plant-map', 'harvests', 'dashboard', 'packages', 'sops', 'ordering', 'supplies', 'tasks', 'reports',
        ]);
    });

    it('cultivation technicians get the short list in CULTIVATION_NAV order', () => {
        expect(keys(navItemsForRole(CATALOGUE, 'technician', ['cultivation']))).toEqual([...CULTIVATION_NAV]);
        expect(CULTIVATION_NAV).toEqual(['log-plant-issue', 'plant-map', 'tasks', 'harvest-day']);
    });

    it('the short list still honours feature flags and missing catalogue entries', () => {
        const withoutHarvestDay = CATALOGUE.filter(i => i.key !== 'harvest-day').map(i => (i.key === 'tasks' ? { ...i, flag: false } : i));
        expect(keys(navItemsForRole(withoutHarvestDay, 'technician', ['cultivation']))).toEqual(['log-plant-issue', 'plant-map']);
    });

    it('a trim technician sees neither plant tools nor the log shortcut', () => {
        expect(keys(navItemsForRole(CATALOGUE, 'technician', ['trim']))).toEqual(['dashboard', 'sops', 'supplies', 'tasks']);
    });

    it('a technician in cultivation and trim keeps the standard rail with the log shortcut', () => {
        expect(keys(navItemsForRole(CATALOGUE, 'technician', ['cultivation', 'trim']))).toEqual([
            'log-plant-issue', 'plant-map', 'harvests', 'dashboard', 'sops', 'supplies', 'tasks',
        ]);
    });

    it('a cultivation department manager keeps Reports (and never loses it to the short list)', () => {
        const visible = keys(navItemsForRole(CATALOGUE, 'department_manager', ['cultivation']));
        expect(visible).toContain('reports');
        expect(visible).toContain('log-plant-issue');
        expect(visible).not.toContain('ordering');
        expect(visible).not.toContain('harvest-day');
    });
});

describe('canSeeNavItem / canQuickLogPlantIssue', () => {
    it('applies minRole below director level only', () => {
        const reports: NavRule = { key: 'reports', minRole: ROLE_LEVELS.department_manager };
        expect(canSeeNavItem(reports, 'technician', ['cultivation'])).toBe(false);
        expect(canSeeNavItem(reports, 'department_manager', [])).toBe(true);
        expect(canSeeNavItem(reports, 'admin', [])).toBe(true);
    });

    it('offers the quick log to cultivation staff and directors, not to other departments', () => {
        expect(canQuickLogPlantIssue('technician', ['cultivation'])).toBe(true);
        expect(canQuickLogPlantIssue('department_manager', ['cultivation', 'lab'])).toBe(true);
        expect(canQuickLogPlantIssue('director', [])).toBe(true);
        expect(canQuickLogPlantIssue('technician', ['extraction'])).toBe(false);
        expect(canQuickLogPlantIssue('technician', [])).toBe(false);
    });
});

describe('normalizeRole', () => {
    it('falls back to technician for unknown or missing roles', () => {
        expect(normalizeRole('director')).toBe('director');
        expect(normalizeRole('owner')).toBe('technician');
        expect(normalizeRole(undefined)).toBe('technician');
    });
});
