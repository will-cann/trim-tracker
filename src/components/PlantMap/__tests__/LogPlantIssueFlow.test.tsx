/**
 * Quick "Log plant issue" entry point (sidebar / AI home): defaults to Scan Metrc tag
 * for instant cross-room plant lookup, with a 1-tap Browse rooms toggle in front of
 * QuickLogSheet, plus the done screen.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import type { RoomLayout } from '../../../types/plantMap';

const mocks = vi.hoisted(() => ({
    getRooms: vi.fn(),
    getRoomLayout: vi.fn(),
    findPlantByTag: vi.fn(),
    logPlantHealthEvent: vi.fn(),
    uploadPlantHealthPhoto: vi.fn(),
    suggestPlantHealthFromPhoto: vi.fn(),
}));

vi.mock('../../../services/apiService', () => ({ apiService: mocks }));

import { LogPlantIssueFlow } from '../LogPlantIssueFlow';

const TAG_GEL = '1A40C030000038B000008955';

const rooms = [
    { id: 'dry', name: 'Dry Room', room_type: 'dry', capacity: 0 },
    { id: 'veg', name: 'Veg A', room_type: 'veg', capacity: 60, layout_rows: 3, layout_cols: 10 },
    { id: 'f1', name: 'Flower 1', room_type: 'flower', capacity: 32, layout_rows: 4, layout_cols: 8 },
];

const plant = (id: string, label: string, strainName: string, row: number | null, col: number | null, tag: string | null = null) => ({
    id, label, strainName, growthPhase: 'flowering' as const, row, col, plantHealth: 100, contaminants: [],
    floweringDate: '2026-11-10', targetHarvestDate: null, vegetativeDate: null, tag,
    feedProfile: 'Heavy', floweringDays: 63, stretchTrait: 'medium' as const, activeIssues: [],
});

const flowerLayout: RoomLayout = {
    room: { id: 'f1', name: 'Flower 1', roomType: 'flower', capacity: 32, layoutRows: 4, layoutCols: 8, layoutMeta: null },
    plants: [plant('p1', 'WC-F-001', 'Wedding Cake', 0, 0), plant('p2', 'GEL-F-002', 'Gelato', 1, 1, TAG_GEL)],
    tables: [], events: [], cells: [], plan: { moves: [], leaveEmpty: [], summary: {} } as unknown as RoomLayout['plan'], otherRooms: [],
};

const tableLayout: RoomLayout = {
    room: { id: 'veg', name: 'Veg A', roomType: 'veg', capacity: 60, layoutRows: 3, layoutCols: 10, layoutMeta: null },
    plants: [],
    tables: [{ id: 't1', row: 0, col: 2, section: 'Upper', plantCount: 12, strains: [{ strain: 'GMO', count: 12 }] }],
    events: [], cells: [], plan: { moves: [], leaveEmpty: [], summary: {} } as unknown as RoomLayout['plan'], otherRooms: [],
};

afterEach(cleanup);

beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mocks.getRooms.mockResolvedValue(rooms);
    mocks.getRoomLayout.mockImplementation(async (id: string) => (id === 'veg' ? tableLayout : flowerLayout));
    mocks.findPlantByTag.mockResolvedValue({ query: '', queryKind: 'full', matches: [] });
    mocks.logPlantHealthEvent.mockResolvedValue({ success: true, created: [{ id: 'ev-1' }], affected: 1 });
});

describe('LogPlantIssueFlow', () => {
    it('renders nothing while closed and does not fetch', () => {
        render(<LogPlantIssueFlow isOpen={false} onClose={() => undefined} onLogged={() => undefined} />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(mocks.getRooms).not.toHaveBeenCalled();
    });

    it('defaults to Scan Metrc tag and logs an issue directly from a scanned tag without picking a room first', async () => {
        mocks.findPlantByTag.mockResolvedValueOnce({
            query: TAG_GEL,
            queryKind: 'full',
            matches: [{ roomId: 'f1', roomName: 'Flower 1', plant: flowerLayout.plants[1] }],
        });
        const onLogged = vi.fn();
        render(<LogPlantIssueFlow isOpen onClose={() => undefined} onLogged={onLogged} />);

        expect(screen.getByRole('tab', { name: /Scan Metrc tag/i }).getAttribute('aria-selected')).toBe('true');
        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: TAG_GEL } });

        await waitFor(() => expect(mocks.findPlantByTag).toHaveBeenCalledWith(TAG_GEL));
        await screen.findByTestId('quicklog-step-2');
        expect(screen.getByTestId('quicklog-match-banner').textContent).toContain('Found in Flower 1 · R2·2');

        fireEvent.click(screen.getByRole('button', { name: /Skip photo/i }));
        await screen.findByTestId('quicklog-step-3');
        fireEvent.click(screen.getByRole('button', { name: /Powdery mildew/ }));
        fireEvent.click(screen.getByRole('button', { name: /Save issue/i }));

        await waitFor(() => expect(mocks.logPlantHealthEvent).toHaveBeenCalledWith({
            plantIds: ['p2'],
            contaminant: 'powdery_mildew',
            severity: 3,
            rotScore: undefined,
            note: undefined,
        }));
        expect(onLogged).toHaveBeenCalledTimes(1);
        const done = await screen.findByTestId('log-issue-done');
        expect(done.textContent).toContain('Flower 1');
    });

    it('switches to Browse rooms (flower first, no dry rooms), runs the quick log and lands on the done screen', async () => {
        const onLogged = vi.fn();
        const onClose = vi.fn();
        render(<LogPlantIssueFlow isOpen onClose={onClose} onLogged={onLogged} />);

        fireEvent.click(screen.getByRole('tab', { name: /Browse rooms/i }));
        const list = await screen.findByTestId('log-issue-rooms');
        const names = Array.from(list.querySelectorAll('.pm-bench-title')).map(el => el.textContent);
        expect(names).toEqual(['Flower 1', 'Veg A']);

        fireEvent.click(screen.getByRole('button', { name: /Flower 1/ }));
        await waitFor(() => expect(mocks.getRoomLayout).toHaveBeenCalledWith('f1'));
        expect(sessionStorage.getItem('plantMap.room')).toBe('f1');

        // Step 1 of QuickLogSheet defaults to Scan Metrc tag with a 1-tap Browse cells toggle and Room back button.
        const step1 = await screen.findByTestId('quicklog-step-1');
        expect(screen.getByRole('tab', { name: /Scan Metrc tag/i }).getAttribute('aria-selected')).toBe('true');
        expect(screen.getByRole('button', { name: /Room/ })).toBeTruthy();

        fireEvent.click(screen.getByRole('tab', { name: /Browse cells/i }));
        expect(step1.textContent).toContain('GEL-F-002');

        fireEvent.click(screen.getByRole('button', { name: /GEL-F-002/ }));
        await screen.findByTestId('quicklog-step-2');
        fireEvent.click(screen.getByRole('button', { name: /Skip photo/i }));
        await screen.findByTestId('quicklog-step-3');
        fireEvent.click(screen.getByRole('button', { name: /Powdery mildew/ }));
        fireEvent.click(screen.getByRole('button', { name: /Save issue/i }));

        await waitFor(() => expect(mocks.logPlantHealthEvent).toHaveBeenCalledWith({
            plantIds: ['p2'],
            contaminant: 'powdery_mildew',
            severity: 3,
            rotScore: undefined,
            note: undefined,
        }));
        expect(onLogged).toHaveBeenCalledTimes(1);

        // Done screen: stays open, offers another round, or Done closes.
        expect(await screen.findByTestId('log-issue-done')).toBeTruthy();
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: /Log another/ }));
        expect(await screen.findByTestId('log-issue-rooms')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('goes back from a table room to the room list and puts the last-used room first', async () => {
        sessionStorage.setItem('plantMap.room', 'veg');
        render(<LogPlantIssueFlow isOpen onClose={() => undefined} onLogged={() => undefined} />);
        fireEvent.click(screen.getByRole('tab', { name: /Browse rooms/i }));
        const list = await screen.findByTestId('log-issue-rooms');
        const names = Array.from(list.querySelectorAll('.pm-bench-title')).map(el => el.textContent);
        expect(names).toEqual(['Veg A', 'Flower 1']);
        expect(list.textContent).toContain('last used');

        fireEvent.click(screen.getByRole('button', { name: /Veg A/ }));
        // A table-granularity room falls back directly to the table picker (no plant tag scan).
        const step1 = await screen.findByTestId('quicklog-step-1');
        expect(step1.textContent).toContain('GMO');
        expect(screen.queryByRole('tab', { name: /Scan Metrc tag/i })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Room/ }));
        expect(await screen.findByTestId('log-issue-rooms')).toBeTruthy();
    });

    it('shows a retry when rooms fail to load in Browse rooms mode', async () => {
        mocks.getRooms.mockRejectedValueOnce(new Error('offline'));
        render(<LogPlantIssueFlow isOpen onClose={() => undefined} onLogged={() => undefined} />);
        fireEvent.click(screen.getByRole('tab', { name: /Browse rooms/i }));
        expect(await screen.findByText('offline')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /retry/i }));
        expect(await screen.findByTestId('log-issue-rooms')).toBeTruthy();
    });
});
