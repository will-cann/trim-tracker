/**
 * Tests for "Suggest from photo" Claude vision prefill inside LogHealthEventModal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const apiMocks = vi.hoisted(() => ({
    logPlantHealthEvent: vi.fn(),
    uploadPlantHealthPhoto: vi.fn(),
    suggestPlantHealthFromPhoto: vi.fn(),
}));

const preparePhotoMock = vi.hoisted(() => vi.fn());

vi.mock('../../../services/apiService', () => ({ apiService: apiMocks }));
vi.mock('../../../lib/imagePrep', () => ({ preparePhoto: preparePhotoMock }));

import { LogHealthEventModal } from '../LogHealthEventModal';

const PREPARED = {
    mediaType: 'image/jpeg',
    data: 'QUJD',
    thumb: 'REVG',
    width: 1200,
    height: 900,
    previewUrl: 'blob:mock-preview',
    takenAt: '2026-12-19T10:00:00.000Z',
};

const PLANTS = [{ id: 'p1', label: 'WC-F-001', strainName: 'Wedding Cake' }];

afterEach(cleanup);

beforeEach(() => {
    vi.clearAllMocks();
    preparePhotoMock.mockResolvedValue(PREPARED);
    apiMocks.logPlantHealthEvent.mockResolvedValue({ success: true, created: [{ id: 'ev-1' }], affected: 1 });
    apiMocks.uploadPlantHealthPhoto.mockResolvedValue({ success: true, photos: [] });
});

async function pickPhoto(container: HTMLElement) {
    const fileInput = container.querySelector('input[type="file"][multiple]') as HTMLInputElement;
    const file = new File(['fake-jpg'], 'cola.jpg', { type: 'image/jpeg' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    await screen.findByRole('button', { name: /Suggest from photo/i });
}

describe('LogHealthEventModal vision prefill', () => {
    it('hides Suggest from photo until a photo is ready, then prefills form without auto-logging', async () => {
        apiMocks.suggestPlantHealthFromPhoto.mockResolvedValue({
            contaminant: 'powdery_mildew',
            severity: 4,
            rotScore: null,
            confidence: 'high',
            summary: 'White powdery patches on upper fan leaves.',
            suggestedNote: 'PM patches across upper canopy leaves.',
        });

        const onLogged = vi.fn();
        const { container } = render(
            <LogHealthEventModal plants={PLANTS} onClose={() => undefined} onLogged={onLogged} />,
        );

        expect(screen.queryByRole('button', { name: /Suggest from photo/i })).toBeNull();

        await pickPhoto(container);
        fireEvent.click(screen.getByRole('button', { name: /Suggest from photo/i }));

        await waitFor(() => expect(apiMocks.suggestPlantHealthFromPhoto).toHaveBeenCalledWith({
            mediaType: 'image/jpeg',
            data: 'QUJD',
            strainName: 'Wedding Cake',
            isTableRoom: false,
        }));

        expect(await screen.findByText(/Suggested: Powdery mildew/i)).toBeTruthy();
        expect(screen.getByText('High confidence')).toBeTruthy();
        expect(screen.getByText(/Prefilled — review before saving/i)).toBeTruthy();

        const select = screen.getByDisplayValue('Powdery mildew') as HTMLSelectElement;
        expect(select.value).toBe('powdery_mildew');
        const notes = screen.getByPlaceholderText(/Grey mold inside/i) as HTMLTextAreaElement;
        expect(notes.value).toBe('PM patches across upper canopy leaves.');

        // Must NEVER auto-log!
        expect(apiMocks.logPlantHealthEvent).not.toHaveBeenCalled();
        expect(onLogged).not.toHaveBeenCalled();

        // Reset restores previous values.
        fireEvent.click(screen.getByRole('button', { name: /Reset/i }));
        expect((screen.getByDisplayValue('Botrytis (bud rot)') as HTMLSelectElement).value).toBe('botrytis');
        expect((screen.getByPlaceholderText(/Grey mold inside/i) as HTMLTextAreaElement).value).toBe('');
    });

    it('preserves user-typed notes when applying a vision suggestion', async () => {
        apiMocks.suggestPlantHealthFromPhoto.mockResolvedValue({
            contaminant: 'botrytis',
            severity: 4,
            rotScore: 2,
            confidence: 'medium',
            summary: 'Brown rot near top bud.',
            suggestedNote: 'AI note should not overwrite.',
        });

        const { container } = render(
            <LogHealthEventModal plants={PLANTS} onClose={() => undefined} onLogged={() => undefined} />,
        );

        const notes = screen.getByPlaceholderText(/Grey mold inside/i) as HTMLTextAreaElement;
        fireEvent.change(notes, { target: { value: 'Spotted near east fan.' } });

        await pickPhoto(container);
        fireEvent.click(screen.getByRole('button', { name: /Suggest from photo/i }));

        await screen.findByText(/Score 2 · Freeze tops/i);
        expect(notes.value).toBe('Spotted near east fan.');
    });

    it('shows explanation without mutating fields when no issue is spotted', async () => {
        apiMocks.suggestPlantHealthFromPhoto.mockResolvedValue({
            contaminant: null,
            severity: null,
            rotScore: null,
            confidence: 'low',
            summary: 'Image is too dark to spot any pest or mold.',
            suggestedNote: null,
        });

        const { container } = render(
            <LogHealthEventModal plants={PLANTS} onClose={() => undefined} onLogged={() => undefined} />,
        );

        await pickPhoto(container);
        fireEvent.click(screen.getByRole('button', { name: /Suggest from photo/i }));

        expect(await screen.findByText('No clear issue spotted')).toBeTruthy();
        expect(screen.getByText('Image is too dark to spot any pest or mold.')).toBeTruthy();
        expect((screen.getByDisplayValue('Botrytis (bud rot)') as HTMLSelectElement).value).toBe('botrytis');
    });

    it('surfaces an inline error when vision analysis fails', async () => {
        apiMocks.suggestPlantHealthFromPhoto.mockRejectedValue(new Error('AI service 529'));

        const { container } = render(
            <LogHealthEventModal plants={PLANTS} onClose={() => undefined} onLogged={() => undefined} />,
        );

        await pickPhoto(container);
        fireEvent.click(screen.getByRole('button', { name: /Suggest from photo/i }));

        expect(await screen.findByText('AI service 529')).toBeTruthy();
    });
});
