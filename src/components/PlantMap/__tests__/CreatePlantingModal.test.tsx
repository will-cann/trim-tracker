/**
 * New Planting on a brand-new facility: no strains or rooms exist yet, which must
 * read as "nothing to pick from, go set it up" rather than a spinner that never ends.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
    getStrains: vi.fn(),
    getRooms: vi.fn(),
    createPlanting: vi.fn(),
}));

vi.mock('../../../services/apiService', () => ({ apiService: mocks }));

import { CreatePlantingModal } from '../CreatePlantingModal';

const strain = { id: 's1', name: 'Gelato', type: 'hybrid', created_at: '' };
const room = { id: 'r1', name: 'Flower 1', roomType: 'flower', capacity: 32, createdAt: '' };

beforeEach(() => {
    mocks.getStrains.mockReset();
    mocks.getRooms.mockReset();
    mocks.createPlanting.mockReset();
});
afterEach(cleanup);

const open = (onOpenSettings?: (section: 'strains' | 'rooms') => void) =>
    render(<CreatePlantingModal activePhase="flowering" onClose={vi.fn()} onSuccess={vi.fn()} onOpenSettings={onOpenSettings} />);

describe('CreatePlantingModal on an empty facility', () => {
    it('shows spinners only while the lists are loading', async () => {
        let resolveStrains!: (value: typeof strain[]) => void;
        mocks.getStrains.mockReturnValue(new Promise(done => { resolveStrains = done; }));
        mocks.getRooms.mockResolvedValue([room]);
        open();
        expect(screen.getByText('Loading strains…')).toBeTruthy();
        await waitFor(() => expect(screen.getByRole('button', { name: /Flower 1/ })).toBeTruthy());
        resolveStrains([strain]);
        await waitFor(() => expect(screen.getByRole('option', { name: 'Gelato' })).toBeTruthy());
        expect(screen.queryByText(/Loading/)).toBeNull();
    });

    it('sends a facility with no strains or rooms to Settings instead of spinning forever', async () => {
        mocks.getStrains.mockResolvedValue([]);
        mocks.getRooms.mockResolvedValue([]);
        const onOpenSettings = vi.fn();
        open(onOpenSettings);
        await waitFor(() => expect(screen.getByText('No strains yet.')).toBeTruthy());
        expect(screen.getByText('No rooms yet.')).toBeTruthy();
        expect(screen.queryByText(/Loading/)).toBeNull();
        expect((screen.getByRole('button', { name: /Create 1 Plant/ }) as HTMLButtonElement).disabled).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'Add rooms in Settings' }));
        expect(onOpenSettings).toHaveBeenCalledWith('rooms');
        fireEvent.click(screen.getByRole('button', { name: 'Add strains in Settings' }));
        expect(onOpenSettings).toHaveBeenCalledWith('strains');
    });

    it('names the Settings section when no navigation is wired', async () => {
        mocks.getStrains.mockResolvedValue([]);
        mocks.getRooms.mockResolvedValue([room]);
        open();
        await waitFor(() => expect(screen.getByText('Add them in Settings → Strains.')).toBeTruthy());
        expect(screen.queryByRole('button', { name: /in Settings/ })).toBeNull();
    });

    it('surfaces a failed load instead of a silent spinner', async () => {
        mocks.getStrains.mockRejectedValue(new Error('network down'));
        mocks.getRooms.mockResolvedValue([room]);
        open();
        await waitFor(() => expect(screen.getByText('network down')).toBeTruthy());
    });
});
