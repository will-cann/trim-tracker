/**
 * Finish-run modal photo gate (migration 080): Finalize stays disabled while
 * a step that requires a photo has none, lists the missing steps, enables
 * once a photo is uploaded, and surfaces a server-side PHOTOS_REQUIRED refusal.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/FinishRunModal.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({
    getProductTypes: vi.fn(),
    getProcessTemplates: vi.fn(),
    getSupplyItems: vi.fn(),
    updateExtractionRun: vi.fn(),
    uploadExtractionRunPhoto: vi.fn(),
    deleteExtractionRunPhoto: vi.fn(),
}));
vi.mock('../../services/apiService', () => {
    class ExtractionRunError extends Error {
        code: string | null;
        missingSteps: unknown[];
        constructor(message: string, code: string | null = null, missingSteps: unknown[] = []) {
            super(message);
            this.code = code;
            this.missingSteps = missingSteps;
        }
    }
    return { apiService: api, ExtractionRunError };
});
vi.mock('../../lib/imagePrep', () => ({
    preparePhoto: vi.fn(async () => ({ mediaType: 'image/jpeg', data: 'AAAA', thumb: 'BBBB', width: 1200, height: 900, blob: new Blob(), thumbDataUrl: 'data:image/jpeg;base64,BBBB' })),
}));

import { FinishRunModal } from '../Extraction/FinishRunModal';
import { ExtractionRunError } from '../../services/apiService';
import type { ExtractionRun } from '../../types/definitions';

const RUN_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const PRESS = 'cccccccc-0000-4000-8000-000000000003';
const WASH = 'cccccccc-0000-4000-8000-000000000001';

const photo = (id: string, runStepId: string) => ({
    id, runId: RUN_ID, runStepId, url: `/p/${id}`, thumbUrl: `/t/${id}`, width: 1200, height: 900, caption: null, takenAt: '2026-01-01T00:00:00.000Z',
});

function makeRun(overrides: Partial<ExtractionRun> = {}): ExtractionRun {
    return {
        id: RUN_ID,
        name: 'GMO rosin',
        status: 'active',
        processType: 'rosin_press',
        strain: 'GMO',
        targetProduct: 'rosin',
        steps: [
            { id: WASH, runId: RUN_ID, stepOrder: 1, name: 'Wash', status: 'completed', requiresPhoto: true, photoMinCount: 1, photos: [photo('p1', WASH)] },
            { id: PRESS, runId: RUN_ID, stepOrder: 2, name: 'Press', status: 'pending', requiresPhoto: true, photoMinCount: 1, photoPrompt: 'plates + gauge', photos: [] },
            // A weight check-in so the default output line seeds a quantity and
            // the photo gate is the only thing holding Finalize.
            { id: 'weigh', runId: RUN_ID, stepOrder: 3, name: 'Weigh', status: 'completed', requiresWeight: true, checkInValue: 42, checkInUnit: 'g', photos: [] },
        ],
        ...overrides,
    } as unknown as ExtractionRun;
}

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.getProductTypes.mockResolvedValue([{ id: 'pt1', name: 'rosin', category: 'finished', defaultUnit: 'g' }]);
    api.getProcessTemplates.mockResolvedValue([]);
    api.getSupplyItems.mockResolvedValue([]);
});
afterEach(cleanup);

const finalizeButton = () => screen.getByRole('button', { name: /Finalize Run/ }) as HTMLButtonElement;
const waitForCatalog = () => waitFor(() => expect(api.getProductTypes).toHaveBeenCalled());

describe('FinishRunModal photo gate', () => {
    it('disables Finalize and names the step while a required photo is missing', async () => {
        render(<FinishRunModal run={makeRun()} onClose={() => undefined} onCompleted={() => undefined} />);
        await waitForCatalog();
        await waitFor(() => expect(screen.getByText(/1 step still needs a photo/)).toBeTruthy());

        const section = screen.getByLabelText('Required photos');
        expect(within(section).getByText(/Step 2: Press/)).toBeTruthy();
        expect(within(section).getByText(/plates \+ gauge/)).toBeTruthy();
        expect(within(section).getByText('0/1')).toBeTruthy();
        expect(within(section).getByText('1/1')).toBeTruthy();
        expect(finalizeButton().disabled).toBe(true);
    });

    it('enables Finalize once the photo is uploaded and sends the completion', async () => {
        api.uploadExtractionRunPhoto.mockResolvedValue({ success: true, photo: photo('p2', PRESS) });
        api.updateExtractionRun.mockResolvedValue({ success: true });
        const onCompleted = vi.fn();
        const onPhotosChanged = vi.fn();
        render(<FinishRunModal run={makeRun()} onClose={() => undefined} onCompleted={onCompleted} onPhotosChanged={onPhotosChanged} />);
        await waitForCatalog();
        await waitFor(() => expect(finalizeButton().disabled).toBe(true));

        const pressCapture = screen.getByTestId(`step-photos-${PRESS}`);
        const input = within(pressCapture).getByTestId('step-photo-camera-input') as HTMLInputElement;
        const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'press.jpg', { type: 'image/jpeg' });
        fireEvent.change(input, { target: { files: [file] } });

        await waitFor(() => expect(api.uploadExtractionRunPhoto).toHaveBeenCalledTimes(1));
        expect(api.uploadExtractionRunPhoto.mock.calls[0][0]).toMatchObject({ runId: RUN_ID, runStepId: PRESS, mediaType: 'image/jpeg', data: 'AAAA', thumb: 'BBBB' });
        await waitFor(() => expect(finalizeButton().disabled).toBe(false));
        expect(onPhotosChanged).toHaveBeenCalled();
        expect(screen.queryByText(/still needs a photo/)).toBeNull();

        fireEvent.click(finalizeButton());
        await waitFor(() => expect(api.updateExtractionRun).toHaveBeenCalledTimes(1));
        expect(api.updateExtractionRun.mock.calls[0][0]).toBe(RUN_ID);
        expect(api.updateExtractionRun.mock.calls[0][1]).toMatchObject({ status: 'completed' });
        await waitFor(() => expect(onCompleted).toHaveBeenCalled());
    });

    it('is satisfied without a photo section when no step requires one', async () => {
        const run = makeRun({ steps: [{ id: 'weigh', runId: RUN_ID, stepOrder: 1, name: 'Weigh', status: 'completed', requiresWeight: true, checkInValue: 42, checkInUnit: 'g' }] as never });
        render(<FinishRunModal run={run} onClose={() => undefined} onCompleted={() => undefined} />);
        await waitForCatalog();
        await waitFor(() => expect(finalizeButton().disabled).toBe(false));
        expect(screen.queryByLabelText('Required photos')).toBeNull();
    });

    it('shows the server’s PHOTOS_REQUIRED refusal with the step names', async () => {
        const run = makeRun();
        run.steps![1].photos = [photo('p2', PRESS)];
        api.updateExtractionRun.mockRejectedValue(new ExtractionRunError(
            'Photos are required before this run can be finalized: Press (0/1)',
            'PHOTOS_REQUIRED',
            [{ stepId: PRESS, name: 'Press', stepOrder: 2, have: 0, need: 1 }],
        ));
        render(<FinishRunModal run={run} onClose={() => undefined} onCompleted={() => undefined} />);
        await waitForCatalog();
        await waitFor(() => expect(finalizeButton().disabled).toBe(false));

        fireEvent.click(finalizeButton());
        expect(await screen.findByText(/Still missing photos: Press \(0\/1\)/)).toBeTruthy();
    });
});
