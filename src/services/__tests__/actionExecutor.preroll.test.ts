/**
 * actionExecutor — pre-roll run actions emitted by the `preroll_run` AI tool.
 *
 * start_preroll_run must create an ACTIVE extraction run carrying the spec;
 * finish_preroll_run must go through the ordinary completion hook with one
 * counted output, the Fill Cones check-in, waste and the cone debit.
 *
 * Run with: npx vitest run src/services/__tests__/actionExecutor.preroll.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProposedAction } from '../../types/definitions';

const mockCreateExtractionRun = vi.fn();
const mockUpdateExtractionRun = vi.fn();

vi.mock('../apiService', () => ({
    apiService: {
        createExtractionRun: (...args: unknown[]) => mockCreateExtractionRun(...args),
        updateExtractionRun: (...args: unknown[]) => mockUpdateExtractionRun(...args),
    },
}));

import { executeAction } from '../actionExecutor';

beforeEach(() => {
    vi.clearAllMocks();
});

describe('actionExecutor — start_preroll_run', () => {
    const base = {
        templateId: 'tmpl-preroll',
        templateName: 'Custom: Pre-Roll Pack',
        templateMatched: true,
        inputMismatch: null,
        runName: 'Blue Dream - Pre-Rolls 1g - 123126',
        strain: 'Blue Dream',
        inputMaterial: 'flower',
        sourcePackageIds: ['pkg-bd'],
        sourcePackageQuantities: { 'pkg-bd': 200 },
        product: 'preroll',
        unitWeightG: 1,
        targetCount: 200,
        plannedCount: 200,
        flowerGrams: 200,
        coneSupplyItemId: 'si-cones-1g',
        coneSupplyName: 'Pre-roll Cones 1g',
        spec: { kind: 'preroll', product: 'preroll', unitWeightG: 1, coneSupplyItemId: 'si-cones-1g', infusionPackageId: null },
    };

    it('creates an active run on the pre-roll template with the spec and flower draw', async () => {
        mockCreateExtractionRun.mockResolvedValue({ id: 'run-1', name: base.runName, steps: [] });

        const outcome = await executeAction({ type: 'start_preroll_run', data: { ...base } } as ProposedAction);

        expect(mockCreateExtractionRun).toHaveBeenCalledTimes(1);
        const arg = mockCreateExtractionRun.mock.calls[0][0];
        expect(arg).toMatchObject({
            templateId: 'tmpl-preroll',
            name: base.runName,
            strain: 'Blue Dream',
            targetProduct: 'preroll',
            sourcePackageIds: ['pkg-bd'],
            sourcePackageQuantities: { 'pkg-bd': 200 },
            status: 'active',
            spec: base.spec,
        });
        expect(outcome.executed).toBe(true);
        expect(outcome.label).toContain('Blue Dream');
        expect(outcome.label).toContain('200');
    });

    it('skips when no flower package was matched, so nothing half-created lands in the workspace', async () => {
        const outcome = await executeAction({
            type: 'start_preroll_run',
            data: { ...base, sourcePackageIds: [], sourcePackageQuantities: {} },
        } as ProposedAction);

        expect(mockCreateExtractionRun).not.toHaveBeenCalled();
        expect(outcome.executed).toBe(false);
        expect(outcome.label).toMatch(/no flower package/i);
    });

    it('skips when the template was not found or inputs mismatch', async () => {
        const noTmpl = await executeAction({ type: 'start_preroll_run', data: { ...base, templateId: null } } as ProposedAction);
        expect(noTmpl.executed).toBe(false);
        expect(noTmpl.label).toMatch(/template not found/i);

        const mismatch = await executeAction({ type: 'start_preroll_run', data: { ...base, inputMismatch: '"Custom: Pre-Roll Pack" does not accept rosin.' } } as ProposedAction);
        expect(mismatch.executed).toBe(false);
        expect(mismatch.label).toContain('does not accept');
        expect(mockCreateExtractionRun).not.toHaveBeenCalled();
    });

    it('builds a spec from the flat fields when the dispatcher did not attach one', async () => {
        mockCreateExtractionRun.mockResolvedValue({ id: 'run-2', steps: [] });
        await executeAction({
            type: 'start_preroll_run',
            data: { ...base, spec: undefined, product: 'preroll_infused', unitWeightG: 0.5, coneSupplyItemId: 'si-half' },
        } as ProposedAction);
        expect(mockCreateExtractionRun.mock.calls[0][0].spec).toEqual({
            kind: 'preroll', product: 'preroll_infused', unitWeightG: 0.5, coneSupplyItemId: 'si-half',
        });
        expect(mockCreateExtractionRun.mock.calls[0][0].targetProduct).toBe('preroll_infused');
    });
});

describe('actionExecutor — finish_preroll_run', () => {
    const base = {
        runId: 'run-1',
        runName: 'Blue Dream - Pre-Rolls 1g - 123126',
        strain: 'Blue Dream',
        product: 'preroll',
        unitWeightG: 1,
        countPacked: 187,
        rejects: 6,
        wasteG: 4,
        conesUsed: 193,
        coneSupplyItemId: 'si-cones-1g',
        fillStepId: 'step-fill',
        inputGrams: 200,
        yieldPct: 93.5,
        gramsPerUnit: 1.07,
    };

    it('completes the run through the completion hook with output, check-in, waste and cone debit', async () => {
        mockUpdateExtractionRun.mockResolvedValue({
            id: 'run-1', status: 'completed',
            outputs: [{ packageId: 'pkg-out', packageType: 'preroll', quantity: 187, unit: 'Each', label: 'Blue Dream - Pre-Roll - 2026-12-31', yieldPct: 93.5, gramsPerUnit: 1.07, wasteWeight: 4 }],
        });

        const outcome = await executeAction({ type: 'finish_preroll_run', data: { ...base } } as ProposedAction);

        expect(mockUpdateExtractionRun).toHaveBeenCalledTimes(1);
        const [id, body] = mockUpdateExtractionRun.mock.calls[0];
        expect(id).toBe('run-1');
        expect(body.status).toBe('completed');
        expect(body.outputs).toEqual([{ packageType: 'preroll', quantity: 187, unit: 'each', strain: 'Blue Dream', notes: undefined }]);
        expect(body.checkIns).toEqual([{ stepId: 'step-fill', value: 187, unit: 'each' }]);
        expect(body.wasteG).toBe(4);
        expect(body.supplies).toEqual([{ supplyItemId: 'si-cones-1g', quantity: 193, notes: 'Cones used (packed + rejects)' }]);
        expect(outcome.executed).toBe(true);
        expect(outcome.label).toContain('187 preroll');
        expect(outcome.label).toContain('93.5% yield');
        expect(outcome.label).toContain('193 cones');
    });

    it('derives cones from packed + rejects when the dispatcher left conesUsed out', async () => {
        mockUpdateExtractionRun.mockResolvedValue({ outputs: [] });
        await executeAction({ type: 'finish_preroll_run', data: { ...base, conesUsed: undefined, rejects: 3 } } as ProposedAction);
        expect(mockUpdateExtractionRun.mock.calls[0][1].supplies).toEqual([
            { supplyItemId: 'si-cones-1g', quantity: 190, notes: 'Cones used (packed + rejects)' },
        ]);
    });

    it('omits waste, check-in and supplies when the run has none to report', async () => {
        mockUpdateExtractionRun.mockResolvedValue({ outputs: [] });
        await executeAction({
            type: 'finish_preroll_run',
            data: { ...base, wasteG: 0, fillStepId: null, coneSupplyItemId: null, conesUsed: 0 },
        } as ProposedAction);
        const body = mockUpdateExtractionRun.mock.calls[0][1];
        expect(body.wasteG).toBeUndefined();
        expect(body.checkIns).toBeUndefined();
        expect(body.supplies).toBeUndefined();
    });

    it('skips without a run id or a packed count', async () => {
        const noRun = await executeAction({ type: 'finish_preroll_run', data: { ...base, runId: undefined } } as ProposedAction);
        expect(noRun.executed).toBe(false);
        const noCount = await executeAction({ type: 'finish_preroll_run', data: { ...base, countPacked: 0 } } as ProposedAction);
        expect(noCount.executed).toBe(false);
        expect(noCount.label).toMatch(/how many/i);
        expect(mockUpdateExtractionRun).not.toHaveBeenCalled();
    });
});
