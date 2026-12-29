import { createRef, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AIEmptyState } from '../AIEmptyState';
import type { TrimEntry } from '../../types/definitions';

type Props = ComponentProps<typeof AIEmptyState>;

function show(overrides: Partial<Props> = {}) {
    const props: Props = {
        workspace: { focus: 'trim', home: 'dashboard', pins: ['dashboard', 'reports', 'tasks'] },
        onOpenWorkspace: vi.fn(), onPersonalize: vi.fn(),
        onSend: vi.fn(), onStartAmbient: vi.fn(), onFileUpload: vi.fn(), onPhotoAttach: vi.fn(),
        isLoading: false, isExecuting: false, isListening: false, voiceMode: 'action',
        onToggleListening: vi.fn(), onSwitchMode: vi.fn(),
        conversations: [], onSelectConversation: vi.fn(), onDeleteConversation: vi.fn(),
        isDragOver: false, onDragOver: vi.fn(), onDragLeave: vi.fn(), onDrop: vi.fn(),
        textareaRef: createRef(), inputText: '', onInputChange: vi.fn(), onKeyDown: vi.fn(),
        onSubmit: vi.fn(event => event.preventDefault()),
        ...overrides,
    };
    render(<AIEmptyState {...props} />);
    return props;
}

const button = (name: string | RegExp) => screen.getByRole('button', { name });
afterEach(cleanup);

describe('Chat home workspace', () => {
    it('opens only the selected workspace, without sending a prompt or starting a chat', () => {
        const props = show({ workspace: { focus: 'trim', home: 'reports', pins: ['dashboard', 'reports', 'tasks'] } });
        expect(screen.getByRole('heading', { name: 'Review trim performance' })).toBeTruthy();
        expect(screen.getAllByRole('button', { name: /^Open / })).toHaveLength(1);
        expect(screen.queryByRole('button', { name: /Start a trim session|tasks are due|Log a plant issue/ })).toBeNull();
        fireEvent.click(button('Open Reports'));
        expect(props.onOpenWorkspace).toHaveBeenCalledOnce();
        expect(props.onPersonalize).not.toHaveBeenCalled();
        fireEvent.click(button(/Change recommended workspace/));
        expect(props.onPersonalize).toHaveBeenCalledOnce();
        expect(props.onSend).not.toHaveBeenCalled();
        expect(props.onSubmit).not.toHaveBeenCalled();
    });

    it('uses the first pin for AI home and counts only active trim batches', () => {
        const entry: TrimEntry = {
            id: 'a', harvestName: 'A', licenseNumber: '1', strain: 'A', startWeight: 1,
            moistureLoss: 0, flowerWeight: 0, shakeWeight: 0, trimWeight: 0, wasteWeight: 0,
            status: 'active', trimmers: [],
        };
        show({
            workspace: { focus: 'trim', home: 'ai', pins: ['dashboard', 'tasks'] },
            session: {
                id: 'session', startTime: '2026-01-01', totalFlower: 0, totalShake: 0, totalTrim: 0, totalWaste: 0,
                entries: [entry, { ...entry, id: 'b', status: 'submitted' }, { ...entry, id: 'c', status: 'upcoming' }],
            },
            onPersonalize: undefined,
        });
        expect(button('Open Trim')).toBeTruthy();
        expect(screen.getByText('One batch is in progress.')).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Change/ })).toBeNull();
    });

    it('keeps quick logging separate from chat and counts a flagged room once across phases', () => {
        const props = show({
            workspace: { focus: 'cultivation', home: 'plant-map', pins: ['plant-map', 'tasks'] },
            plantMapSummary: [
                { roomId: 'one', contaminants: ['other'] }, { roomId: 'one', contaminants: ['insects'] },
                { roomId: 'two', contaminants: [] },
            ],
            onLogPlantIssue: vi.fn(),
        });
        expect(screen.getByText('One room has a flagged issue.')).toBeTruthy();
        fireEvent.click(button('Log a plant issue'));
        expect(props.onLogPlantIssue).toHaveBeenCalledOnce();
        expect(props.onOpenWorkspace).not.toHaveBeenCalled();
        expect(props.onSend).not.toHaveBeenCalled();
    });

    it('keeps the composer and recent conversations accessible with setup and prompts collapsed', () => {
        const props = show({
            workspace: { focus: 'harvest', home: 'harvests', pins: ['harvests', 'packages'] },
            harvests: [{ status: 'drying' }, { status: 'planning' }, { status: 'completed' }],
            inputText: 'What’s drying?',
            conversations: [{ id: 'c', title: 'Harvest weights', updatedAt: new Date().toISOString() }],
            facilitySetup: { loading: false, hasLicenses: false, hasRooms: true, hasStrains: true },
            onNavigateToSettings: vi.fn(),
        });
        expect(screen.getByText('2 harvests are still open.')).toBeTruthy();
        expect(screen.getByRole('textbox')).toBeTruthy();
        fireEvent.click(button('Send message'));
        expect(props.onSubmit).toHaveBeenCalledOnce();
        fireEvent.click(button(/^Harvest weights/));
        expect(props.onSelectConversation).toHaveBeenCalledWith('c');
        fireEvent.click(button('Delete conversation: Harvest weights'));
        expect(props.onDeleteConversation).toHaveBeenCalledWith('c');
        expect(props.onSelectConversation).toHaveBeenCalledOnce();
        expect(screen.queryByText('Add a facility license')).toBeNull();
        fireEvent.click(button(/Set up your facility/));
        fireEvent.click(button(/Add a facility license/));
        expect(props.onNavigateToSettings).toHaveBeenCalledWith('licenses');
        expect(button('Explore all workflows').getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(button('Explore all workflows'));
        fireEvent.click(button('Start a trim session'));
        expect(props.onSend).toHaveBeenCalledWith('Start a trim session');
    });

    it('keeps the setup steps open under the headline while nothing in the facility exists yet', () => {
        const props = show({
            workspace: { focus: 'operations', home: 'reports', pins: ['reports', 'tasks'] },
            facilitySetup: { loading: false, hasLicenses: false, hasRooms: false, hasStrains: false },
            onNavigateToSettings: vi.fn(),
        });
        expect(button(/Set up your facility/).getAttribute('aria-expanded')).toBe('true');
        const headline = screen.getByRole('heading', { name: 'Review facility performance' });
        const steps = screen.getByText('Add a facility license');
        expect(headline.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(steps.compareDocumentPosition(screen.getByRole('textbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        fireEvent.click(button(/Set up a room/));
        expect(props.onNavigateToSettings).toHaveBeenCalledWith('rooms');
        expect(props.onOpenWorkspace).not.toHaveBeenCalled();
    });

    it.each([{ workspace: null }, { onOpenWorkspace: undefined }])('preserves fallback prompts with %o', overrides => {
        const props = show(overrides);
        expect(screen.queryByRole('region', { name: 'Recommended workspace' })).toBeNull();
        fireEvent.click(button('Start a trim session'));
        expect(props.onSend).toHaveBeenCalledWith('Start a trim session');
    });
});
