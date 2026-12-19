/**
 * Tests photo attachment upload when executing an AI log_plant_health_event action.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiMocks = vi.hoisted(() => ({
    logPlantHealthEvent: vi.fn(),
    uploadPlantHealthPhoto: vi.fn(),
    getPlantMap: vi.fn(),
    getRoomMap: vi.fn(),
}));

vi.mock('../apiService', () => ({ apiService: apiMocks }));

import { executeAction } from '../actionExecutor';

beforeEach(() => {
    vi.clearAllMocks();
});

describe('executeAction log_plant_health_event with photo', () => {
    it('logs the health event and uploads the attached photo to created events', async () => {
        apiMocks.logPlantHealthEvent.mockResolvedValue({
            success: true,
            created: [{ id: 'ev-1' }, { id: 'ev-2' }],
            affected: 2,
        });
        apiMocks.uploadPlantHealthPhoto.mockResolvedValue({ success: true, photos: [] });

        const result = await executeAction({
            type: 'log_plant_health_event',
            data: {
                plantIds: ['p1', 'p2'],
                contaminant: 'botrytis',
                severity: 4,
                note: 'Grey mold on upper cola',
                photo: {
                    mediaType: 'image/jpeg',
                    data: 'QUJD',
                    thumb: 'REVG',
                    width: 1200,
                    height: 900,
                    takenAt: '2026-12-19T12:00:00.000Z',
                },
            },
        });

        expect(result.executed).toBe(true);
        expect(result.label).toContain('with photo');
        expect(apiMocks.uploadPlantHealthPhoto).toHaveBeenCalledWith({
            eventIds: ['ev-1', 'ev-2'],
            mediaType: 'image/jpeg',
            data: 'QUJD',
            thumb: 'REVG',
            width: 1200,
            height: 900,
            takenAt: '2026-12-19T12:00:00.000Z',
        });
    });

    it('keeps the logged event successful if the photo upload fails', async () => {
        apiMocks.logPlantHealthEvent.mockResolvedValue({
            success: true,
            created: [{ id: 'ev-1' }],
            affected: 1,
        });
        apiMocks.uploadPlantHealthPhoto.mockRejectedValue(new Error('Storage hiccup'));

        const result = await executeAction({
            type: 'log_plant_health_event',
            data: {
                plantIds: ['p1'],
                contaminant: 'powdery_mildew',
                severity: 2,
                photo: { mediaType: 'image/jpeg', data: 'QUJD' },
            },
        });

        expect(result.executed).toBe(true);
        expect(result.label).toContain('photo upload failed');
    });

    it('skips uploadPlantHealthPhoto when no photo is attached', async () => {
        apiMocks.logPlantHealthEvent.mockResolvedValue({
            success: true,
            created: [{ id: 'ev-1' }],
            affected: 1,
        });

        const result = await executeAction({
            type: 'log_plant_health_event',
            data: {
                plantIds: ['p1'],
                contaminant: 'thrips',
                severity: 2,
            },
        });

        expect(result.executed).toBe(true);
        expect(apiMocks.uploadPlantHealthPhoto).not.toHaveBeenCalled();
    });
});
