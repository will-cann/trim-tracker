/**
 * Mobile Plant Map layout + 3-screen Quick Log flow tests (plant rooms,
 * table-granularity rooms, and mobile schedule day list).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import type { RoomLayout, HotspotSummary } from '../../../types/plantMap';
import { scoreHotspots, planMoves } from '../../../types/plantMap';

const mocks = vi.hoisted(() => ({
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

const preparePhotoMock = vi.hoisted(() => vi.fn());

vi.mock('../../../services/apiService', () => ({ apiService: mocks }));
vi.mock('../../../lib/imagePrep', () => ({ preparePhoto: preparePhotoMock }));

import { RoomLayoutView } from '../RoomLayoutView';
import { MobileScheduleList } from '../MobileScheduleList';

const NOW = Date.now();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const PREPARED = {
    mediaType: 'image/jpeg',
    data: 'QUJD',
    thumb: 'REVG',
    width: 1200,
    height: 900,
    previewUrl: 'blob:mobile-preview',
    takenAt: '2026-12-19T10:00:00.000Z',
};

function mockMobileMatchMedia(isMobile: boolean) {
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: vi.fn((query: string) => ({
            matches: query.includes('max-width: 767px') ? isMobile : false,
            media: query,
            onchange: null,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            addListener: vi.fn(),
            removeListener: vi.fn(),
            dispatchEvent: vi.fn(),
        })),
    });
}

function buildPlantLayout(): RoomLayout {
    const rows = 2, cols = 4;
    const events = [
        {
            id: 'e1', plantId: 'p1', plantLabel: 'WC-F-001', strainName: 'Wedding Cake',
            roomId: 'r1', roomName: 'Flower 1', row: 0, col: 0,
            contaminant: 'botrytis', severity: 3, note: null, growthPhase: 'flowering',
            floweringDay: 45, status: 'active' as const, rotScore: null, source: 'app' as const,
            observedAt: daysAgo(1), resolvedAt: null,
        },
    ];
    const plants = [
        {
            id: 'p1', label: 'WC-F-001', strainName: 'Wedding Cake', growthPhase: 'flowering' as const,
            row: 0, col: 0, plantHealth: 70, contaminants: ['botrytis'],
            floweringDate: daysAgo(45).slice(0, 10), targetHarvestDate: null, vegetativeDate: null,
            tag: null, feedProfile: 'Heavy', floweringDays: 63, stretchTrait: 'high' as const,
            activeIssues: [{ contaminant: 'botrytis', severity: 3, observedAt: daysAgo(1) }],
        },
        {
            id: 'p2', label: 'GEL-F-002', strainName: 'Gelato', growthPhase: 'flowering' as const,
            row: 1, col: 1, plantHealth: 100, contaminants: [],
            floweringDate: daysAgo(45).slice(0, 10), targetHarvestDate: null, vegetativeDate: null,
            tag: null, feedProfile: 'Medium', floweringDays: 59, stretchTrait: 'medium' as const,
            activeIssues: [],
        },
    ];
    const cells = scoreHotspots(
        events.map(e => ({ row: e.row, col: e.col, contaminant: e.contaminant, severity: e.severity, observedAt: e.observedAt, status: e.status })),
        { rows, cols, now: NOW },
    ).cells;
    const plan = planMoves({
        id: 'r1', name: 'Flower 1', rows, cols, cells,
        plants: plants.map(p => ({
            id: p.id, label: p.label, strainName: p.strainName, row: p.row, col: p.col,
            growthPhase: p.growthPhase, floweringDate: p.floweringDate, floweringDays: p.floweringDays,
            stretchTrait: p.stretchTrait, feedProfile: p.feedProfile,
            activeIssues: p.activeIssues.map(i => ({ contaminant: i.contaminant, severity: i.severity })),
        })),
    }, { now: NOW });
    return {
        room: { id: 'r1', name: 'Flower 1', roomType: 'flower', capacity: 8, layoutRows: rows, layoutCols: cols, layoutMeta: null },
        plants, tables: [], events, cells, plan, otherRooms: [],
    };
}

const hotspots: HotspotSummary = {
    windowDays: null, contaminant: 'botrytis',
    rooms: [{
        roomId: 'r1', roomName: 'Flower 1', roomType: 'flower', hasLayout: true,
        activeEvents: 1, eventsInWindow: 1, activePlants: 1,
        contaminants: { botrytis: 1 }, hottestCells: [{ row: 0, col: 0, score: 0.45, events: 1 }],
    }],
    strains: [],
    totals: { active: 1, inWindow: 1, plantsWithActive: 1 },
};

const rooms = [{ id: 'r1', name: 'Flower 1', room_type: 'flower', layout_rows: 2, layout_cols: 4 }];

afterEach(() => {
    cleanup();
    mockMobileMatchMedia(false);
});

beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mockMobileMatchMedia(true);
    preparePhotoMock.mockResolvedValue(PREPARED);
    mocks.getRoomLayout.mockResolvedValue(buildPlantLayout());
    mocks.getHotspots.mockResolvedValue(hotspots);
    mocks.logPlantHealthEvent.mockResolvedValue({ success: true, created: [{ id: 'ev-new' }], affected: 1 });
    mocks.uploadPlantHealthPhoto.mockResolvedValue({ success: true, photos: [] });
});

describe('Mobile RoomLayoutView + 3-screen Quick Log', () => {
    it('renders the mobile bench list, switches to zoomable grid, and opens planner in a BottomSheet', async () => {
        render(<RoomLayoutView rooms={rooms} onChanged={() => undefined} />);
        expect(await screen.findByTestId('mobile-bench-list')).toBeTruthy();
        expect(screen.getByText('Bench R1')).toBeTruthy();
        expect(screen.getByText('Bench R2')).toBeTruthy();

        // Desktop side panel is NOT rendered inline on mobile.
        expect(document.querySelector('aside.room-map-panel')).toBeNull();

        // Switch to Grid view and exercise zoom controls.
        fireEvent.click(screen.getByRole('tab', { name: /Grid/i }));
        expect(screen.getByText('100%')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
        expect(screen.getByText('125%')).toBeTruthy();

        // Open Move Planner in a BottomSheet from the sticky bar.
        fireEvent.click(screen.getByRole('button', { name: /Plan/i }));
        expect(await screen.findByRole('dialog', { name: /Move plan/i })).toBeTruthy();
        expect(screen.getByText('Isolate')).toBeTruthy();
    });

    it('completes the 3-screen Quick Log flow: pick cell -> photo + vision prefill -> issue & save', async () => {
        mocks.suggestPlantHealthFromPhoto.mockResolvedValue({
            contaminant: 'spider_mites',
            severity: 3,
            rotScore: null,
            confidence: 'high',
            summary: 'Fine webbing and stippling on lower leaf.',
            suggestedNote: 'Spider mite stippling on lower canopy.',
        });

        const onChanged = vi.fn();
        render(<RoomLayoutView rooms={rooms} onChanged={onChanged} />);
        await screen.findByTestId('mobile-bench-list');

        // Tap "Quick log" on the sticky bottom bar → Screen 1 defaults to Scan Metrc tag
        fireEvent.click(screen.getByRole('button', { name: /Quick log/i }));
        const step1 = await screen.findByTestId('quicklog-step-1');
        expect(step1).toBeTruthy();
        expect(screen.getByRole('tab', { name: /Scan Metrc tag/i }).getAttribute('aria-selected')).toBe('true');

        // Toggle to "Browse cells" and pick GEL-F-002 → Screen 2 (Photo)
        fireEvent.click(screen.getByRole('tab', { name: /Browse cells/i }));
        fireEvent.click(within(step1).getByRole('button', { name: /GEL-F-002/ }));
        const step2 = await screen.findByTestId('quicklog-step-2');
        expect(step2).toBeTruthy();

        // Capture/pick a photo, then tap "Suggest from photo" (advances to Screen 3 prefilled!)
        const fileInput = step2.querySelector('input[type="file"][capture="environment"]') as HTMLInputElement;
        fireEvent.change(fileInput, { target: { files: [new File(['jpg'], 'mite.jpg', { type: 'image/jpeg' })] } });
        const suggestBtn = await screen.findByRole('button', { name: /Suggest from photo/i });
        fireEvent.click(suggestBtn);

        // Screen 3 (Issue & Save) opens with spider_mites prefilled and never auto-logged.
        const step3 = await screen.findByTestId('quicklog-step-3');
        expect(step3).toBeTruthy();
        expect(screen.getByText(/Suggested: Spider mites/i)).toBeTruthy();
        expect(mocks.logPlantHealthEvent).not.toHaveBeenCalled();

        // Tap Save issue → logs event then uploads photo.
        fireEvent.click(screen.getByRole('button', { name: /Save issue/i }));

        await waitFor(() => expect(mocks.logPlantHealthEvent).toHaveBeenCalledWith({
            plantIds: ['p2'],
            contaminant: 'spider_mites',
            severity: 3,
            rotScore: undefined,
            note: 'Spider mite stippling on lower canopy.',
        }));
        await waitFor(() => expect(mocks.uploadPlantHealthPhoto).toHaveBeenCalledWith({
            eventIds: ['ev-new'],
            mediaType: 'image/jpeg',
            data: 'QUJD',
            thumb: 'REVG',
            width: 1200,
            height: 900,
            takenAt: '2026-12-19T10:00:00.000Z',
        }));
        expect(onChanged).toHaveBeenCalled();
    });

    it('retries failed photo upload in Quick Log without re-creating the health event', async () => {
        mocks.uploadPlantHealthPhoto
            .mockRejectedValueOnce(new Error('Network offline'))
            .mockResolvedValueOnce({ success: true, photos: [] });

        render(<RoomLayoutView rooms={rooms} onChanged={() => undefined} />);
        await screen.findByTestId('mobile-bench-list');

        // Tap a plant → inspector bottom sheet → Log issue → skips straight to Screen 2 (Photo).
        fireEvent.click(screen.getByText('GEL-F-002'));
        await screen.findByRole('dialog', { name: 'GEL-F-002' });
        fireEvent.click(screen.getByRole('button', { name: 'Log issue' }));

        const step2 = await screen.findByTestId('quicklog-step-2');
        const fileInput = step2.querySelector('input[type="file"][capture="environment"]') as HTMLInputElement;
        fireEvent.change(fileInput, { target: { files: [new File(['jpg'], 'rot.jpg', { type: 'image/jpeg' })] } });
        await screen.findByRole('button', { name: /Next: pick issue/i });
        fireEvent.click(screen.getByRole('button', { name: /Next: pick issue/i }));

        await screen.findByTestId('quicklog-step-3');
        fireEvent.click(screen.getByRole('button', { name: /Save issue/i }));

        // First upload fails → shows Retry upload (1) and does not close.
        expect(await screen.findByRole('button', { name: /Retry upload \(1\)/i })).toBeTruthy();
        expect(mocks.logPlantHealthEvent).toHaveBeenCalledTimes(1);

        // Retry uploads photo without creating a second event.
        fireEvent.click(screen.getByRole('button', { name: /Retry upload \(1\)/i }));
        await waitFor(() => expect(mocks.uploadPlantHealthPhoto).toHaveBeenCalledTimes(2));
        expect(mocks.logPlantHealthEvent).toHaveBeenCalledTimes(1);
    });

    it('supports mobile bench list and Quick Score flow on a table-granularity room', async () => {
        const base = buildPlantLayout();
        mocks.getRoomLayout.mockResolvedValue({
            ...base,
            room: { ...base.room, layoutRows: 2, layoutCols: 3, layoutMeta: { sections: [{ name: 'Upper Deck', rowStart: 0, rowCount: 1 }, { name: 'Lower Deck', rowStart: 1, rowCount: 1 }] } },
            plants: [],
            tables: [
                { id: 't1', row: 0, col: 0, section: 'Upper Deck', strains: [{ strain: 'GSB4', count: 12 }], plantCount: 12 },
                { id: 't2', row: 1, col: 2, section: 'Lower Deck', strains: [{ strain: 'BDZ', count: 12 }], plantCount: 12 },
            ],
            events: [],
            plan: { roomId: 'r1', suggestions: [], avoidCells: [], summary: { plantsWithActiveSpread: 0, plantsAtRisk: 0, emptySafeCells: 4, emptyHotCells: 0 } },
        });

        render(<RoomLayoutView rooms={rooms} onChanged={() => undefined} />);
        expect(await screen.findByTestId('mobile-bench-list')).toBeTruthy();
        expect(screen.getByText('GSB4')).toBeTruthy();

        // Tap BDZ table → TableInspector bottom sheet → Score this table → Quick Log Screen 2
        fireEvent.click(screen.getByText('BDZ'));
        await screen.findByRole('dialog', { name: 'BDZ' });
        fireEvent.click(screen.getByRole('button', { name: /Score this table/i }));

        await screen.findByTestId('quicklog-step-2');
        fireEvent.click(screen.getByRole('button', { name: /Skip photo/i }));

        await screen.findByTestId('quicklog-step-3');
        fireEvent.click(screen.getByText('Freeze tops'));
        fireEvent.click(screen.getByRole('button', { name: /Save table score/i }));

        await waitFor(() => expect(mocks.logPlantHealthEvent).toHaveBeenCalledWith({
            roomId: 'r1',
            row: 1,
            col: 2,
            strainName: 'BDZ',
            contaminant: 'botrytis',
            rotScore: 2,
            severity: 4,
            note: undefined,
        }));
    });
});

describe('MobileScheduleList', () => {
    it('renders cultivation blocks grouped by start day', () => {
        render(
            <MobileScheduleList
                resources={[{ id: 'r1', name: 'Flower 1', group: 'Flowering' }]}
                blocks={[
                    {
                        id: 'b1',
                        resourceId: 'r1',
                        blockStart: new Date(2026, 11, 19, 9, 0),
                        blockEnd: new Date(2027, 1, 15, 9, 0),
                        label: 'Wedding Cake',
                        sublabel: '24 plants',
                        status: 'active',
                        color: '#3BB570',
                    },
                ]}
            />,
        );
        expect(screen.getByTestId('mobile-schedule-list')).toBeTruthy();
        expect(screen.getByText('Wedding Cake')).toBeTruthy();
        expect(screen.getByText('Flower 1')).toBeTruthy();
    });
});
