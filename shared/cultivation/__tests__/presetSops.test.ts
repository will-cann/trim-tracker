import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { CULTIVATION_PRESET_SOPS } from '../presetSops';
import {
    buildCultivationSOPSchedule,
    getPhaseColumns,
    getTotalWeeks,
    PHASE_ORDER,
    TRACK_ORDER,
} from '../../../src/components/Cultivation/cultivationSOPAdapter';
import type { ProcessTemplate } from '../../../src/types/definitions';

const VALID_TRACKS = new Set(TRACK_ORDER);
const VALID_PHASES = new Set(PHASE_ORDER);
const VALID_TASK_CATEGORIES = new Set([
    'cultivation',
    'harvest',
    'ipm',
    'environmental',
    'equipment',
    'compliance',
    'packaging',
    'qc_testing',
    'sanitation',
    'other',
]);

describe('CULTIVATION_PRESET_SOPS library', () => {
    it('contains a rich library of uniquely named SOPs', () => {
        expect(CULTIVATION_PRESET_SOPS.length).toBeGreaterThanOrEqual(8);
        const names = CULTIVATION_PRESET_SOPS.map(s => s.name);
        expect(new Set(names).size).toBe(names.length);
        for (const sop of CULTIVATION_PRESET_SOPS) {
            expect(sop.name.trim().length).toBeGreaterThan(5);
            expect(sop.description.trim().length).toBeGreaterThan(20);
            expect(sop.steps.length).toBeGreaterThanOrEqual(8);
        }
    });

    it('uses valid phase durations with at least 1 active phase week per SOP', () => {
        for (const sop of CULTIVATION_PRESET_SOPS) {
            const total = getTotalWeeks(sop.phaseDurations);
            expect(total, sop.name).toBeGreaterThanOrEqual(2);
            for (const phase of PHASE_ORDER) {
                const weeks = sop.phaseDurations[phase as keyof typeof sop.phaseDurations];
                expect(Number.isInteger(weeks), `${sop.name} ${phase}`).toBe(true);
                expect(weeks, `${sop.name} ${phase}`).toBeGreaterThanOrEqual(0);
            }
            const cols = getPhaseColumns(sop.phaseDurations);
            expect(cols.length, sop.name).toBeGreaterThanOrEqual(1);
        }
    });

    it('keeps every step within valid track, phase, week, day, and category bounds', () => {
        for (const sop of CULTIVATION_PRESET_SOPS) {
            for (const step of sop.steps) {
                const ctx = `${sop.name} -> ${step.name}`;
                expect(step.name.trim().length, ctx).toBeGreaterThan(0);
                expect(step.description.trim().length, ctx).toBeGreaterThan(10);
                expect(VALID_TRACKS.has(step.track), ctx).toBe(true);
                expect(VALID_PHASES.has(step.phase), ctx).toBe(true);
                expect(VALID_TASK_CATEGORIES.has(step.taskCategory), ctx).toBe(true);

                const phaseLen = sop.phaseDurations[step.phase];
                expect(phaseLen, `${ctx} targets inactive phase ${step.phase}`).toBeGreaterThan(0);
                expect(step.phaseWeek, ctx).toBeGreaterThanOrEqual(1);
                expect(step.phaseWeek, ctx).toBeLessThanOrEqual(phaseLen);

                if (step.phaseDay != null) {
                    const minDay = (step.phaseWeek - 1) * 7 + 1;
                    const maxDay = step.phaseWeek * 7;
                    expect(step.phaseDay, `${ctx} day ${step.phaseDay} outside W${step.phaseWeek}`).toBeGreaterThanOrEqual(minDay);
                    expect(step.phaseDay, `${ctx} day ${step.phaseDay} outside W${step.phaseWeek}`).toBeLessThanOrEqual(maxDay);
                }

                if (step.isSpan) {
                    expect(step.spanEndWeek, `${ctx} missing spanEndWeek`).toBeDefined();
                    expect(step.spanEndWeek!, ctx).toBeGreaterThanOrEqual(step.phaseWeek);
                    expect(step.spanEndWeek!, ctx).toBeLessThanOrEqual(phaseLen);
                } else {
                    expect(step.spanEndWeek, `${ctx} non-span has spanEndWeek`).toBeUndefined();
                }

                if (step.estHandsOnHours != null) {
                    expect(step.estHandsOnHours, ctx).toBeGreaterThan(0);
                }

                if (step.recurrence) {
                    expect(step.recurrence.everyWeeks, ctx).toBeGreaterThanOrEqual(1);
                }
            }
        }
    });

    it('has non-overlapping spans and no point-event/span collisions on any (track, phase)', () => {
        for (const sop of CULTIVATION_PRESET_SOPS) {
            for (const track of TRACK_ORDER) {
                for (const phase of PHASE_ORDER) {
                    const relevant = sop.steps.filter(s => s.track === track && s.phase === phase);
                    const spans = relevant.filter(s => s.isSpan);
                    const points = relevant.filter(s => !s.isSpan);

                    const coveredWeeks = new Set<number>();
                    for (const span of spans) {
                        for (let w = span.phaseWeek; w <= (span.spanEndWeek ?? span.phaseWeek); w++) {
                            expect(
                                coveredWeeks.has(w),
                                `${sop.name}: overlapping ${track} spans at ${phase} W${w}`,
                            ).toBe(false);
                            coveredWeeks.add(w);
                        }
                    }

                    for (const pt of points) {
                        expect(
                            coveredWeeks.has(pt.phaseWeek),
                            `${sop.name}: point event "${pt.name}" collides with ${track} span at ${phase} W${pt.phaseWeek}`,
                        ).toBe(false);
                    }
                }
            }
        }
    });

    it('provides complete environment-target span coverage for every active phase week', () => {
        for (const sop of CULTIVATION_PRESET_SOPS) {
            for (const phase of PHASE_ORDER) {
                const phaseLen = sop.phaseDurations[phase as keyof typeof sop.phaseDurations];
                if (phaseLen === 0) continue;

                const envSteps = sop.steps.filter(s => s.track === 'environment' && s.phase === phase);
                expect(envSteps.length, `${sop.name} ${phase} has no environment targets`).toBeGreaterThan(0);

                const covered = new Set<number>();
                for (const s of envSteps) {
                    expect(s.isSpan, `${sop.name} -> ${s.name}`).toBe(true);
                    expect(s.envTargets, `${sop.name} -> ${s.name}`).toBeDefined();
                    expect(s.envTargets?.tempDay, `${sop.name} -> ${s.name}`).toBeTruthy();
                    expect(s.envTargets?.humidity, `${sop.name} -> ${s.name}`).toBeTruthy();
                    for (let w = s.phaseWeek; w <= (s.spanEndWeek ?? s.phaseWeek); w++) {
                        covered.add(w);
                    }
                }
                for (let w = 1; w <= phaseLen; w++) {
                    expect(covered.has(w), `${sop.name} missing environment target for ${phase} W${w}`).toBe(true);
                }
            }
        }
    });

    it('renders cleanly through buildCultivationSOPSchedule', () => {
        for (const sop of CULTIVATION_PRESET_SOPS) {
            const template: ProcessTemplate = {
                id: 'preset-test',
                name: sop.name,
                description: sop.description,
                processType: 'custom',
                domain: 'cultivation',
                phaseDurations: sop.phaseDurations,
                acceptedInputs: [],
                producibleOutputs: [],
                standardBatchSizeG: null,
                isPreset: true,
                isActive: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z',
                steps: sop.steps.map((s, idx) => ({
                    id: `step-${idx + 1}`,
                    templateId: 'preset-test',
                    stepOrder: idx + 1,
                    name: s.name,
                    description: s.description,
                    inputType: null,
                    outputType: null,
                    equipmentType: null,
                    expectedYieldPct: null,
                    estDurationHours: null,
                    estHandsOnHours: s.estHandsOnHours ?? null,
                    isOptional: false,
                    track: s.track,
                    phase: s.phase,
                    phaseWeek: s.phaseWeek,
                    phaseDay: s.phaseDay ?? null,
                    isSpan: s.isSpan ?? false,
                    spanEndWeek: s.spanEndWeek ?? null,
                    envTargets: s.envTargets ?? null,
                    taskCategory: s.taskCategory,
                    onCompleteAction: null,
                    requiresSupplies: s.requiresSupplies ?? null,
                    isCritical: s.isCritical ?? false,
                    recurrence: s.recurrence ?? null,
                })),
            };

            const { resources, blocks } = buildCultivationSOPSchedule(template, new Date('2026-01-01T00:00:00Z'));
            expect(resources).toHaveLength(TRACK_ORDER.length);
            expect(blocks.length, sop.name).toBeGreaterThanOrEqual(sop.steps.length);
            for (const b of blocks) {
                expect(b.blockEnd.getTime(), `${sop.name} -> ${b.label}`).toBeGreaterThan(b.blockStart.getTime());
            }
        }
    });

    it('stays in sync with migrations/081_cultivation_preset_sops.sql', () => {
        const sqlPath = resolve(process.cwd(), 'migrations/081_cultivation_preset_sops.sql');
        const migrationSql = readFileSync(sqlPath, 'utf8');

        // Every preset SOP name must appear in the migration SQL.
        for (const sop of CULTIVATION_PRESET_SOPS) {
            expect(migrationSql, `missing ${sop.name}`).toContain(`'${sop.name.replace(/'/g, "''")}'`);
        }

        // Verify balanced $$ dollar-quoting so scripts/run-migration.mjs splits cleanly into 4 statements.
        const dollarMatches = migrationSql.match(/\$\$/g) ?? [];
        expect(dollarMatches.length).toBe(4);
    });
});
