/**
 * Component tests for Metrc tag scanning in QuickLogSheet and RoomLayoutView:
 *  - Default Scan Metrc tag mode + 1-tap toggle to Browse cells
 *  - Table-granularity room fallback (no plant tag scan forced)
 *  - Live camera barcode scan matching a plant in the current room
 *  - Cross-room lookup ("Found in Flower 2 · R3·4")
 *  - Unplaced plant match ("Not placed on grid")
 *  - Ambiguous trailing digits chooser
 *  - Tag not found with 1-tap "Scan again" and "Browse cells"
 *  - Camera permission denied / unavailable graceful degradation to wedge + manual input
 *  - RoomLayoutView direct "Scan tag" action (current room focus + cross-room jump)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import type { MapPlant, RoomLayout, HotspotSummary } from '../../../types/plantMap';
import { scoreHotspots, planMoves } from '../../../types/plantMap';

const apiMocks = vi.hoisted(() => ({
    getRoomLayout: vi.fn(),
    findPlantByTag: vi.fn(),
    getHotspots: vi.fn(),
    importRoomSheet: vi.fn(),
    setPlantPositions: vi.fn(),
    createTask: vi.fn(),
    createTasks: vi.fn(),
    updateRoom: vi.fn(),
    logPlantHealthEvent: vi.fn(),
    resolvePlantHealthEvents: vi.fn(),
    uploadPlantHealthPhoto: vi.fn(),
    suggestPlantHealthFromPhoto: vi.fn(),
}));

type ScanCallback = (result: { getText: () => string } | undefined) => void;
const zxingState = vi.hoisted(() => ({
    callback: null as ScanCallback | null,
    stopMock: vi.fn(),
    rejectWith: null as Error | null,
}));

vi.mock('../../../services/apiService', () => ({ apiService: apiMocks }));

vi.mock('@zxing/browser', () => ({
    BrowserMultiFormatReader: class MockBrowserMultiFormatReader {
        decodeFromVideoDevice(_deviceId: unknown, _video: unknown, cb: ScanCallback) {
            zxingState.callback = cb;
            if (zxingState.rejectWith) {
                return Promise.reject(zxingState.rejectWith);
            }
            return Promise.resolve({
                stop: zxingState.stopMock,
                switchTorch: undefined,
            });
        }
    },
}));

import { QuickLogSheet } from '../QuickLogSheet';
import { RoomLayoutView } from '../RoomLayoutView';

const TAG_R1_P1 = '1A40C030000038B000001111';
const TAG_R1_P2 = '1A40C030000038B000002222';
const TAG_R1_UNPLACED = '1A40C030000038B000003333';
const TAG_R2_P9 = '1A40C030000038B000009999';
const TAG_AMBIG_A = '1A40C030000038B000018955';
const TAG_AMBIG_B = '1A40C030000038B000028955';

const makePlant = (overrides: Partial<MapPlant> & Pick<MapPlant, 'id' | 'label' | 'strainName'>): MapPlant => ({
    growthPhase: 'flowering',
    row: 0,
    col: 0,
    plantHealth: 100,
    contaminants: [],
    floweringDate: '2026-11-10',
    targetHarvestDate: null,
    vegetativeDate: null,
    tag: null,
    feedProfile: 'Heavy',
    floweringDays: 63,
    stretchTrait: 'medium',
    activeIssues: [],
    ...overrides,
});

const FLOWER_1_PLANTS: MapPlant[] = [
    makePlant({ id: 'p1', label: 'WC-F-001', strainName: 'Wedding Cake', row: 0, col: 0, tag: TAG_R1_P1 }),
    makePlant({ id: 'p2', label: 'GEL-F-002', strainName: 'Gelato', row: 1, col: 2, tag: TAG_R1_P2 }),
    makePlant({ id: 'p3', label: 'ZK-F-003', strainName: 'Zkittlez', row: null, col: null, tag: TAG_R1_UNPLACED }),
];

const FLOWER_2_PLANT: MapPlant = makePlant({
    id: 'p9',
    label: 'GMO-F-009',
    strainName: 'GMO',
    row: 2,
    col: 3,
    tag: TAG_R2_P9,
});

function buildLayout(roomId: string, roomName: string, plants: MapPlant[]): RoomLayout {
    const rows = 4;
    const cols = 4;
    const cells = scoreHotspots([], { rows, cols }).cells;
    const plan = planMoves({
        id: roomId, name: roomName, rows, cols, cells,
        plants: plants.map(p => ({
            id: p.id, label: p.label, strainName: p.strainName, row: p.row, col: p.col,
            growthPhase: p.growthPhase, floweringDate: p.floweringDate, floweringDays: p.floweringDays,
            stretchTrait: p.stretchTrait, feedProfile: p.feedProfile, activeIssues: [],
        })),
    });
    return {
        room: { id: roomId, name: roomName, roomType: 'flower', capacity: 16, layoutRows: rows, layoutCols: cols, layoutMeta: null },
        plants,
        tables: [],
        events: [],
        cells,
        plan,
        otherRooms: [],
    };
}

const hotspots: HotspotSummary = {
    windowDays: null,
    contaminant: 'botrytis',
    rooms: [],
    strains: [],
    totals: { active: 0, inWindow: 0, plantsWithActive: 0 },
};

function installMockMediaDevices(available: boolean) {
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        writable: true,
        value: available ? { getUserMedia: vi.fn() } : undefined,
    });
}

afterEach(() => {
    cleanup();
    zxingState.callback = null;
    zxingState.rejectWith = null;
    installMockMediaDevices(true);
});

beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    zxingState.callback = null;
    zxingState.rejectWith = null;
    installMockMediaDevices(true);
    apiMocks.getHotspots.mockResolvedValue(hotspots);
    apiMocks.findPlantByTag.mockResolvedValue({ query: '', queryKind: 'full', matches: [] });
    apiMocks.logPlantHealthEvent.mockResolvedValue({ success: true, created: [{ id: 'ev-1' }], affected: 1 });
    apiMocks.getRoomLayout.mockImplementation(async (id: string) =>
        id === 'r2' ? buildLayout('r2', 'Flower 2', [FLOWER_2_PLANT]) : buildLayout('r1', 'Flower 1', FLOWER_1_PLANTS),
    );
});

describe('QuickLogSheet — Metrc tag scan default & edge cases', () => {
    it('defaults to Scan Metrc tag mode and switches to Browse cells in one tap', () => {
        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        expect(screen.getByRole('tab', { name: /Scan Metrc tag/i }).getAttribute('aria-selected')).toBe('true');
        expect(screen.getByTestId('metrc-tag-finder')).toBeTruthy();

        fireEvent.click(screen.getByRole('tab', { name: /Browse cells/i }));
        expect(screen.getByRole('tab', { name: /Browse cells/i }).getAttribute('aria-selected')).toBe('true');
        expect(screen.getByText('WC-F-001')).toBeTruthy();
        expect(screen.getByText('GEL-F-002')).toBeTruthy();
    });

    it('falls back to the table picker for table-granularity rooms without forcing plant tag scanning', () => {
        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={[]}
                tables={[
                    { id: 't1', row: 0, col: 0, section: 'Upper', strains: [{ strain: 'GSB4', count: 12 }], plantCount: 12 },
                ]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        expect(screen.queryByTestId('metrc-tag-finder')).toBeNull();
        expect(screen.queryByRole('tab', { name: /Scan Metrc tag/i })).toBeNull();
        expect(screen.getByText('GSB4')).toBeTruthy();
    });

    it('matches a plant in the current room from live camera scan without calling cross-room API', async () => {
        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        await waitFor(() => expect(zxingState.callback).not.toBeNull());
        await act(async () => {
            zxingState.callback?.({ getText: () => TAG_R1_P2 });
        });

        await screen.findByTestId('quicklog-step-2');
        expect(apiMocks.findPlantByTag).not.toHaveBeenCalled();
        expect(screen.getByTestId('quicklog-match-banner').textContent).toContain('Found in Flower 1 · R2·3');
        expect(screen.getByText(/GEL-F-002/)).toBeTruthy();
    });

    it('resolves a scanned tag from a different room via backend lookup and logs the issue on that plant', async () => {
        apiMocks.findPlantByTag.mockResolvedValueOnce({
            query: TAG_R2_P9,
            queryKind: 'full',
            matches: [{ roomId: 'r2', roomName: 'Flower 2', plant: FLOWER_2_PLANT }],
        });
        const onLogged = vi.fn();

        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={onLogged}
            />,
        );

        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: TAG_R2_P9 } });

        await waitFor(() => expect(apiMocks.findPlantByTag).toHaveBeenCalledWith(TAG_R2_P9));
        await screen.findByTestId('quicklog-step-2');
        expect(screen.getByTestId('quicklog-match-banner').textContent).toContain('Found in Flower 2 · R3·4');

        fireEvent.click(screen.getByRole('button', { name: /Skip photo/i }));
        await screen.findByTestId('quicklog-step-3');
        fireEvent.click(screen.getByRole('button', { name: /Save issue/i }));

        await waitFor(() => expect(apiMocks.logPlantHealthEvent).toHaveBeenCalledWith(
            expect.objectContaining({ plantIds: ['p9'] }),
        ));
        expect(onLogged).toHaveBeenCalledWith({ roomName: 'Flower 2' });
    });

    it('handles an unplaced plant match clearly ("Not placed on grid") and allows logging', async () => {
        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: '3333' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        await screen.findByTestId('quicklog-step-2');
        expect(screen.getByTestId('quicklog-match-banner').textContent).toContain('Not placed on grid');

        fireEvent.click(screen.getByRole('button', { name: /Skip photo/i }));
        await screen.findByTestId('quicklog-step-3');
        fireEvent.click(screen.getByRole('button', { name: /Save issue/i }));

        await waitFor(() => expect(apiMocks.logPlantHealthEvent).toHaveBeenCalledWith(
            expect.objectContaining({ plantIds: ['p3'] }),
        ));
    });

    it('lets the grower pick from ambiguous trailing-digit matches', async () => {
        const ambigPlants = [
            makePlant({ id: 'pa', label: 'OG-001', strainName: 'OG Kush', row: 0, col: 0, tag: TAG_AMBIG_A }),
            makePlant({ id: 'pb', label: 'OG-002', strainName: 'OG Kush', row: 1, col: 1, tag: TAG_AMBIG_B }),
        ];

        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={ambigPlants}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: '8955' } });
        fireEvent.click(screen.getByRole('button', { name: 'Find' }));

        const chooser = await screen.findByTestId('tag-ambiguous-list');
        expect(chooser.textContent).toContain('OG-001');
        expect(chooser.textContent).toContain('OG-002');

        fireEvent.click(screen.getByRole('button', { name: /OG-002/ }));
        await screen.findByTestId('quicklog-step-2');
        expect(screen.getByText(/OG-002/)).toBeTruthy();
    });

    it('shows tag-not-found state with 1-tap Scan again and Browse cells buttons', async () => {
        apiMocks.findPlantByTag.mockResolvedValueOnce({ query: '7777', queryKind: 'suffix', matches: [] });

        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: '7777' } });
        fireEvent.click(screen.getByRole('button', { name: 'Find' }));

        const notice = await screen.findByTestId('tag-not-found-notice');
        expect(notice.textContent).toContain('No live plant found');

        // 1-tap Scan again clears the error.
        fireEvent.click(screen.getByRole('button', { name: /Scan again/i }));
        expect(screen.queryByTestId('tag-not-found-notice')).toBeNull();

        // Trigger again and use 1-tap Browse cells inside the error notice.
        apiMocks.findPlantByTag.mockResolvedValueOnce({ query: '7777', queryKind: 'suffix', matches: [] });
        fireEvent.input(input, { target: { value: '7777' } });
        fireEvent.click(screen.getByRole('button', { name: 'Find' }));
        await screen.findByTestId('tag-not-found-notice');
        fireEvent.click(screen.getByRole('button', { name: 'Browse cells' }));

        expect(screen.getByRole('tab', { name: /Browse cells/i }).getAttribute('aria-selected')).toBe('true');
        expect(screen.getByText('WC-F-001')).toBeTruthy();
    });

    it('degrades cleanly when camera permission is denied or mediaDevices is unavailable', async () => {
        const denied = new Error('Permission denied');
        denied.name = 'NotAllowedError';
        zxingState.rejectWith = denied;

        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );

        const camNotice = await screen.findByTestId('camera-unavailable-notice');
        expect(camNotice.textContent).toContain('Camera permission denied');

        // Manual / wedge input still resolves the plant seamlessly.
        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: '1111' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        await screen.findByTestId('quicklog-step-2');
        expect(screen.getByText(/WC-F-001/)).toBeTruthy();

        // Also verify missing navigator.mediaDevices does not crash.
        cleanup();
        zxingState.rejectWith = null;
        installMockMediaDevices(false);
        render(
            <QuickLogSheet
                isOpen
                roomId="r1"
                roomName="Flower 1"
                plants={FLOWER_1_PLANTS}
                tables={[]}
                onClose={() => undefined}
                onLogged={() => undefined}
            />,
        );
        expect(await screen.findByTestId('camera-unavailable-notice')).toBeTruthy();
        expect(screen.getByLabelText(/Metrc tag or last digits/i)).toBeTruthy();
    });
});

describe('RoomLayoutView — direct Scan tag action', () => {
    const rooms = [
        { id: 'r1', name: 'Flower 1', room_type: 'flower', layout_rows: 4, layout_cols: 4 },
        { id: 'r2', name: 'Flower 2', room_type: 'flower', layout_rows: 4, layout_cols: 4 },
    ];

    it('highlights a plant in the current room and switches rooms seamlessly on cross-room scan', async () => {
        render(<RoomLayoutView rooms={rooms} onChanged={() => undefined} />);
        await screen.findAllByText('WC-F-001');

        // Scan a tag in the current room (Flower 1)
        fireEvent.click(screen.getByRole('button', { name: /Scan tag/i }));
        await screen.findByTestId('metrc-tag-finder');
        const input = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input, { target: { value: TAG_R1_P2 } });

        expect(await screen.findByText(/Found GEL-F-002 · R2·3/)).toBeTruthy();
        const chip = document.querySelector('[data-plant-id="p2"]') as HTMLElement;
        expect(chip.className).toContain('selected');

        // Now scan a tag belonging to Flower 2 → switches room, shows location, highlights p9
        apiMocks.findPlantByTag.mockResolvedValueOnce({
            query: TAG_R2_P9,
            queryKind: 'full',
            matches: [{ roomId: 'r2', roomName: 'Flower 2', plant: FLOWER_2_PLANT }],
        });
        fireEvent.click(screen.getByRole('button', { name: /Scan tag/i }));
        await screen.findByTestId('metrc-tag-finder');
        const input2 = screen.getByLabelText(/Metrc tag or last digits/i) as HTMLInputElement;
        fireEvent.input(input2, { target: { value: TAG_R2_P9 } });

        expect(await screen.findByText(/Found in Flower 2 · R3·4/)).toBeTruthy();
        await waitFor(() => expect(apiMocks.getRoomLayout).toHaveBeenCalledWith('r2'));
        await waitFor(() => {
            const p9Chip = document.querySelector('[data-plant-id="p9"]') as HTMLElement | null;
            expect(p9Chip?.className).toContain('selected');
        });
    });
});
