import { describe, it, expect } from 'vitest';
import {
    availableHomeWidgets, defaultHomeWidgets, DEFAULT_HOME_WIDGETS, HOME_WIDGET_IDS, HOME_WIDGET_SIZES,
} from '../workspace';
import {
    homeDefaultLabel, mergeWorkPreferences, parseHomeWidgetLayout, resolveHomeLayout, sameLayout, splitWorkPreferences,
} from '../homeWidgets';

const director = { role: 'director', departments: [] as string[] };
const grower = { role: 'technician', departments: ['cultivation'] };
const trimmer = { role: 'technician', departments: ['trim'] };

describe('availableHomeWidgets', () => {
    it('gives a director everything the company has data for', () => {
        const all = availableHomeWidgets(director, { metrcConnected: true, billingSelfServe: true, extractionEnabled: true });
        expect(all).toEqual([...HOME_WIDGET_IDS]);
    });

    it('hides Metrc and AI credits until the company has them', () => {
        const ids = availableHomeWidgets(director);
        expect(ids).not.toContain('metrc');
        expect(ids).not.toContain('ai-credits');
        expect(ids).toContain('room-health');
    });

    it('follows the sidebar rules for a cultivation technician', () => {
        const ids = availableHomeWidgets(grower, { metrcConnected: true, billingSelfServe: true });
        expect(ids).toContain('room-health');
        expect(ids).toContain('watch-list');
        expect(ids).toContain('today');
        expect(ids).not.toContain('trim-throughput');
        expect(ids).not.toContain('packages');
        expect(ids).not.toContain('ai-credits');
        expect(ids).not.toContain('metrc');
    });

    it('lets compliance see the Metrc widget but never billing', () => {
        const ids = availableHomeWidgets({ role: 'technician', departments: ['compliance'] }, { metrcConnected: true, billingSelfServe: true });
        expect(ids).toContain('metrc');
        expect(ids).not.toContain('ai-credits');
    });
});

describe('defaultHomeWidgets', () => {
    it('is the Director default in the brief', () => {
        const available = availableHomeWidgets(director, { metrcConnected: true });
        expect(defaultHomeWidgets('operations', available)).toEqual([
            { id: 'room-health', size: 2 },
            { id: 'today', size: 1 },
            { id: 'harvest-pipeline', size: 1 },
            { id: 'trim-throughput', size: 1 },
            { id: 'metrc', size: 1 },
        ]);
    });

    it('drops defaults the person may not see', () => {
        const ids = defaultHomeWidgets('operations', availableHomeWidgets(director)).map(w => w.id);
        expect(ids).not.toContain('metrc');
        expect(ids).toEqual(['room-health', 'today', 'harvest-pipeline', 'trim-throughput']);
    });

    it('falls back to Today, but never past what access allows', () => {
        expect(defaultHomeWidgets('lab', ['today'])).toEqual([{ id: 'today', size: 1 }]);
        expect(defaultHomeWidgets('lab', [])).toEqual([]);
    });

    it('names only real widgets with their declared size', () => {
        for (const layout of Object.values(DEFAULT_HOME_WIDGETS)) {
            for (const id of layout) expect(HOME_WIDGET_IDS).toContain(id);
        }
        expect(HOME_WIDGET_SIZES['room-health']).toBe(2);
        expect(HOME_WIDGET_SIZES['today']).toBe(1);
    });
});

describe('parseHomeWidgetLayout', () => {
    it('ignores unknown ids, duplicates and bad sizes', () => {
        expect(parseHomeWidgetLayout([
            { id: 'today', size: 2 },
            { id: 'dry-rooms', size: 1 },
            { id: 'today', size: 1 },
            { id: 'room-health', size: 7 },
            'watch-list',
            42,
        ])).toEqual([
            { id: 'today', size: 2 },
            { id: 'room-health', size: 2 },
            { id: 'watch-list', size: 1 },
        ]);
    });

    it('returns null for anything that is not a list', () => {
        expect(parseHomeWidgetLayout(null)).toBeNull();
        expect(parseHomeWidgetLayout({ id: 'today' })).toBeNull();
        expect(parseHomeWidgetLayout([])).toEqual([]);
    });
});

describe('resolveHomeLayout', () => {
    const available = availableHomeWidgets(director, { metrcConnected: true });

    it('uses the saved order, trimmed to what the person may see today', () => {
        const saved = [{ id: 'metrc' as const, size: 1 as const }, { id: 'ai-credits' as const, size: 1 as const }, { id: 'today' as const, size: 1 as const }];
        expect(resolveHomeLayout(saved, 'operations', available)).toEqual({
            layout: [{ id: 'metrc', size: 1 }, { id: 'today', size: 1 }],
            custom: true,
        });
    });

    it('falls back to the focus default when nothing was saved', () => {
        const { layout, custom } = resolveHomeLayout(null, 'trim', availableHomeWidgets(trimmer));
        expect(custom).toBe(false);
        expect(layout.map(w => w.id)).toEqual(['trim-throughput', 'today']);
    });

    it('falls back when nothing saved survives access', () => {
        const { layout, custom } = resolveHomeLayout([{ id: 'packages', size: 1 }], 'cultivation', availableHomeWidgets(grower));
        expect(custom).toBe(false);
        expect(layout[0].id).toBe('room-health');
    });

    it('keeps a deliberately empty home empty', () => {
        expect(resolveHomeLayout([], 'operations', available)).toEqual({ layout: [], custom: true });
    });

    it('compares layouts by id and size', () => {
        expect(sameLayout([{ id: 'today', size: 1 }], [{ id: 'today', size: 1 }])).toBe(true);
        expect(sameLayout([{ id: 'today', size: 1 }], [{ id: 'today', size: 2 }])).toBe(false);
    });
});

describe('work_preferences column sharing', () => {
    const widgets = [{ id: 'today' as const, size: 1 as const }];

    it('reads every legacy shape unchanged', () => {
        expect(splitWorkPreferences(null)).toEqual({ workPreferences: null, homeWidgets: null });
        expect(splitWorkPreferences('skipped')).toEqual({ workPreferences: 'skipped', homeWidgets: null });
        expect(splitWorkPreferences({ focus: 'trim', home: 'dashboard' })).toEqual({ workPreferences: { focus: 'trim', home: 'dashboard' }, homeWidgets: null });
    });

    it('reads the layout next to any workspace state', () => {
        expect(splitWorkPreferences({ widgets })).toEqual({ workPreferences: null, homeWidgets: widgets });
        expect(splitWorkPreferences({ skipped: true, widgets })).toEqual({ workPreferences: 'skipped', homeWidgets: widgets });
        expect(splitWorkPreferences({ focus: 'trim', home: 'dashboard', widgets: [{ id: 'nope' }] }))
            .toEqual({ workPreferences: { focus: 'trim', home: 'dashboard' }, homeWidgets: [] });
    });

    it('saving a layout keeps the workspace choice', () => {
        expect(mergeWorkPreferences(null, { homeWidgets: widgets })).toEqual({ widgets });
        expect(mergeWorkPreferences('skipped', { homeWidgets: widgets })).toEqual({ skipped: true, widgets });
        expect(mergeWorkPreferences({ focus: 'trim', home: 'dashboard' }, { homeWidgets: widgets }))
            .toEqual({ focus: 'trim', home: 'dashboard', widgets });
    });

    it('saving a workspace keeps the layout', () => {
        expect(mergeWorkPreferences({ skipped: true, widgets }, { workPreferences: { focus: 'trim', home: 'dashboard' } }))
            .toEqual({ focus: 'trim', home: 'dashboard', widgets });
        expect(mergeWorkPreferences({ focus: 'trim', home: 'dashboard', widgets }, { workPreferences: 'skipped' }))
            .toEqual({ skipped: true, widgets });
    });

    it('resetting the layout restores the legacy shapes', () => {
        expect(mergeWorkPreferences({ widgets }, { homeWidgets: null })).toBeNull();
        expect(mergeWorkPreferences({ skipped: true, widgets }, { homeWidgets: null })).toBe('skipped');
        expect(mergeWorkPreferences({ focus: 'trim', home: 'dashboard', widgets }, { homeWidgets: null }))
            .toEqual({ focus: 'trim', home: 'dashboard' });
    });
});

describe('homeDefaultLabel', () => {
    it('names the role for privileged people and the focus otherwise', () => {
        expect(homeDefaultLabel('operations', 'director')).toBe('Director');
        expect(homeDefaultLabel('operations', 'admin')).toBe('Admin');
        expect(homeDefaultLabel('cultivation', 'technician')).toBe('Cultivation');
    });
});
