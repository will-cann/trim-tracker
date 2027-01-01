/**
 * "Pre-roll run" sheet: material → start → finish, plus resuming an open run.
 * The API is mocked; what matters is the payload sent to create / complete the
 * run (spec, flower draw, counted output, cone debit, waste) and the math shown.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
    getPrerollRunSetup: vi.fn(),
    createExtractionRun: vi.fn(),
    updateExtractionRun: vi.fn(),
}));

vi.mock('../../../services/apiService', () => ({ apiService: mocks }));

import { PrerollRunSheet } from '../PrerollRunSheet';

const setup = () => ({
    templates: {
        preroll: { id: 'tmpl-pr', name: 'Custom: Pre-Roll Pack', product: 'preroll', acceptedInputs: ['flower', 'shake'], steps: [{ id: 's1', stepOrder: 1, name: 'Grind', requiresWeight: false, weightUnit: null }, { id: 's2', stepOrder: 2, name: 'Fill Cones', requiresWeight: true, weightUnit: 'each' }] },
        preroll_infused: { id: 'tmpl-inf', name: 'Custom: Infused Pre-Rolls', product: 'preroll_infused', acceptedInputs: ['flower'], steps: [] },
    },
    products: [
        { name: 'preroll', displayName: 'Pre-Roll', gramWeight: 1 },
        { name: 'preroll_infused', displayName: 'Infused Pre-Roll', gramWeight: 1 },
    ],
    coneSupplies: [
        { id: 'si-1g', name: 'Pre-roll Cones 1g', unit: 'ea', quantityOnHand: 500, parLevel: 500, sizeG: 1 },
        { id: 'si-half', name: 'Pre-roll Cones 0.5g', unit: 'ea', quantityOnHand: 40, parLevel: 500, sizeG: 0.5 },
        { id: 'si-tubes', name: 'Pre-roll Tubes', unit: 'ea', quantityOnHand: 900, parLevel: 500, sizeG: null },
    ],
    sourcePackages: [
        { id: 'pkg-bd', label: 'BD-FLR-2026-12-20', packageType: 'flower', strain: 'Blue Dream', quantity: 300, unit: 'Grams', licenseNumber: 'LIC-1' },
        { id: 'pkg-gel', label: 'GEL-SHAKE-2026-12-18', packageType: 'shake', strain: 'Gelato', quantity: 80, unit: 'Grams', licenseNumber: 'LIC-1' },
    ],
    infusionPackages: [],
    openRuns: [] as Array<Record<string, unknown>>,
});

afterEach(cleanup);

beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPrerollRunSetup.mockResolvedValue(setup());
    mocks.createExtractionRun.mockResolvedValue({
        id: 'run-1', name: 'Blue Dream - Pre-Rolls 1g - 123126', strain: 'Blue Dream',
        steps: [{ id: 'rs1', name: 'Grind' }, { id: 'rs2', name: 'Fill Cones' }],
    });
    mocks.updateExtractionRun.mockResolvedValue({
        id: 'run-1', status: 'completed',
        outputs: [{ packageId: 'pkg-out', packageType: 'preroll', quantity: 187, unit: 'Each', label: 'Blue Dream - Pre-Roll - 2026-12-31', yieldPct: 93.5, gramsPerUnit: 1.07, wasteWeight: 4 }],
    });
});

const openSheet = async () => {
    const onChanged = vi.fn();
    render(<PrerollRunSheet isOpen onClose={() => undefined} onChanged={onChanged} />);
    await screen.findByTestId('preroll-material');
    return { onChanged };
};

describe('PrerollRunSheet', () => {
    it('derives the flower draw from a target count and starts an active run with the spec', async () => {
        const { onChanged } = await openSheet();

        fireEvent.change(screen.getByPlaceholderText('e.g. 200'), { target: { value: '200' } });
        fireEvent.click(screen.getByText(/Blue Dream · flower/));

        // 200 × 1 g = 200 g drawn from the 300 g package.
        const grams = screen.getByLabelText('Grams to use from BD-FLR-2026-12-20') as HTMLInputElement;
        expect(grams.value).toBe('200');
        expect(screen.getByTestId('preroll-plan-summary').textContent).toContain('200');

        fireEvent.click(screen.getByText('Review'));
        await screen.findByTestId('preroll-start');
        // Cone item auto-picked by size.
        expect((screen.getByDisplayValue(/Pre-roll Cones 1g/) as HTMLSelectElement).value).toBe('si-1g');

        fireEvent.click(screen.getByText('Start run'));
        await screen.findByTestId('preroll-finish');

        expect(mocks.createExtractionRun).toHaveBeenCalledTimes(1);
        expect(mocks.createExtractionRun.mock.calls[0][0]).toMatchObject({
            templateId: 'tmpl-pr',
            strain: 'Blue Dream',
            targetProduct: 'preroll',
            status: 'active',
            sourcePackageIds: ['pkg-bd'],
            sourcePackageQuantities: { 'pkg-bd': 200 },
            spec: { kind: 'preroll', product: 'preroll', unitWeightG: 1, coneSupplyItemId: 'si-1g', infusionPackageId: null },
        });
        expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('finishes through the completion hook with the counted output, check-in, waste and cones (packed + rejects)', async () => {
        const { onChanged } = await openSheet();
        fireEvent.click(screen.getByText(/Blue Dream · flower/));
        fireEvent.click(screen.getByText('Review'));
        await screen.findByTestId('preroll-start');
        fireEvent.click(screen.getByText('Start run'));
        const finish = await screen.findByTestId('preroll-finish');

        // Pre-filled with the planned count (300 g / 1 g).
        const packed = within(finish).getAllByRole('spinbutton')[0] as HTMLInputElement;
        expect(packed.value).toBe('300');
        fireEvent.change(packed, { target: { value: '187' } });
        fireEvent.change(within(finish).getAllByRole('spinbutton')[1], { target: { value: '6' } });
        fireEvent.change(within(finish).getAllByRole('spinbutton')[2], { target: { value: '4' } });

        const summary = screen.getByTestId('preroll-finish-summary').textContent || '';
        expect(summary).toContain('62.33%');       // 187 × 1 g / 300 g
        expect(summary).toContain('−193 Pre-roll Cones 1g');

        fireEvent.click(screen.getByText(/Finish & create package/));
        await screen.findByTestId('preroll-done');

        expect(mocks.updateExtractionRun).toHaveBeenCalledTimes(1);
        const [id, body] = mocks.updateExtractionRun.mock.calls[0];
        expect(id).toBe('run-1');
        expect(body).toMatchObject({
            status: 'completed',
            outputs: [{ packageType: 'preroll', quantity: 187, unit: 'each', strain: 'Blue Dream' }],
            checkIns: [{ stepId: 'rs2', value: 187, unit: 'each' }],
            wasteG: 4,
            supplies: [{ supplyItemId: 'si-1g', quantity: 193 }],
        });
        expect(screen.getByTestId('preroll-done').textContent).toContain('187 pre-rolls packaged');
        expect(screen.getByTestId('preroll-done').textContent).toContain('93.5% yield');
        expect(onChanged).toHaveBeenCalledTimes(2);
    });

    it('lists open pre-roll runs and resumes one straight into the finish screen', async () => {
        const s = setup();
        s.openRuns = [{
            id: 'run-old', name: 'Gelato - Pre-Rolls 0.5g - 123026', strain: 'Gelato', status: 'active', targetProduct: 'preroll',
            spec: { kind: 'preroll', product: 'preroll', unitWeightG: 0.5, coneSupplyItemId: 'si-half', infusionPackageId: null },
            startedAt: '2026-12-30T18:00:00Z', createdAt: '2026-12-30T18:00:00Z', inputGrams: 100, sourceCount: 1, fillStepId: 'old-fill',
        }];
        mocks.getPrerollRunSetup.mockResolvedValue(s);
        await openSheet();

        const resume = screen.getByTestId('preroll-resume');
        expect(resume.textContent).toContain('≈200 units');
        fireEvent.click(resume);
        const finish = await screen.findByTestId('preroll-finish');
        expect((within(finish).getAllByRole('spinbutton')[0] as HTMLInputElement).value).toBe('200');

        fireEvent.click(screen.getByText(/Finish & create package/));
        await screen.findByTestId('preroll-done');
        expect(mocks.createExtractionRun).not.toHaveBeenCalled();
        expect(mocks.updateExtractionRun.mock.calls[0][0]).toBe('run-old');
        expect(mocks.updateExtractionRun.mock.calls[0][1]).toMatchObject({
            outputs: [{ packageType: 'preroll', quantity: 200, unit: 'each' }],
            checkIns: [{ stepId: 'old-fill', value: 200, unit: 'each' }],
            supplies: [{ supplyItemId: 'si-half', quantity: 200 }],
        });
    });

    it('blocks Review when the draw exceeds the package', async () => {
        await openSheet();
        fireEvent.click(screen.getByText(/Gelato · shake/));
        fireEvent.change(screen.getByLabelText('Grams to use from GEL-SHAKE-2026-12-18'), { target: { value: '120' } });
        expect(screen.getByText(/only has 80 g/)).toBeTruthy();
        expect((screen.getByText('Review').closest('button') as HTMLButtonElement).disabled).toBe(true);
    });
});
