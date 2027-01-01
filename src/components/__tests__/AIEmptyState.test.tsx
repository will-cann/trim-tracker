import { createRef, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AIEmptyState } from '../AIEmptyState';

type Props = ComponentProps<typeof AIEmptyState>;

function show(overrides: Partial<Props> = {}) {
    const props: Props = {
        workspace: { focus: 'trim', home: 'dashboard', pins: ['dashboard', 'reports', 'tasks'] },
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
const follows = (first: Element, second: Element) =>
    Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
afterEach(cleanup);

describe('Chat home', () => {
    it('renders no recommended-workspace block: the command box leads, with the pinned prompts under it', () => {
        const props = show({ workspace: { focus: 'trim', home: 'reports', pins: ['dashboard', 'reports', 'tasks'] } });
        expect(screen.queryByRole('region', { name: 'Recommended workspace' })).toBeNull();
        expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Open |^Change/ })).toBeNull();
        const composer = screen.getByRole('textbox');
        const chip = button('Start a trim session');
        expect(follows(composer, chip)).toBe(true);
        expect(button('Show this week’s trim report')).toBeTruthy();
        fireEvent.click(chip);
        expect(props.onSend).toHaveBeenCalledWith('Start a trim session');
        expect(props.onSubmit).not.toHaveBeenCalled();
    });

    it('keeps quick logging separate from chat', () => {
        const props = show({
            workspace: { focus: 'cultivation', home: 'plant-map', pins: ['plant-map', 'tasks'] },
            onLogPlantIssue: vi.fn(),
        });
        fireEvent.click(button('Log a plant issue'));
        expect(props.onLogPlantIssue).toHaveBeenCalledOnce();
        expect(props.onSend).not.toHaveBeenCalled();
    });

    it('keeps the composer, setup steps and recent conversations accessible', () => {
        const props = show({
            workspace: { focus: 'harvest', home: 'harvests', pins: ['harvests', 'packages'] },
            inputText: 'What’s drying?',
            conversations: [{ id: 'c', title: 'Harvest weights', updatedAt: new Date().toISOString() }],
            facilitySetup: { loading: false, hasLicenses: false, hasRooms: true, hasStrains: true },
            onNavigateToSettings: vi.fn(),
        });
        fireEvent.click(button('Send message'));
        expect(props.onSubmit).toHaveBeenCalledOnce();
        fireEvent.click(button(/^Harvest weights/));
        expect(props.onSelectConversation).toHaveBeenCalledWith('c');
        fireEvent.click(button('Delete conversation: Harvest weights'));
        expect(props.onDeleteConversation).toHaveBeenCalledWith('c');
        expect(props.onSelectConversation).toHaveBeenCalledOnce();
        fireEvent.click(button(/Add a facility license/));
        expect(props.onNavigateToSettings).toHaveBeenCalledWith('licenses');
        expect(button('Explore all workflows').getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(button('Explore all workflows'));
        fireEvent.click(button('Record harvest weights'));
        expect(props.onSend).toHaveBeenCalledWith('Record harvest weights');
    });

    it('shows the setup steps open, above the composer, whenever facility config is incomplete', () => {
        const props = show({
            workspace: { focus: 'operations', home: 'reports', pins: ['reports', 'tasks'] },
            facilitySetup: { loading: false, hasLicenses: false, hasRooms: false, hasStrains: false },
            onNavigateToSettings: vi.fn(),
        });
        const toggle = button(/Set up your facility/);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(follows(screen.getByText('Add a facility license'), screen.getByRole('textbox'))).toBe(true);
        fireEvent.click(button(/Set up a room/));
        expect(props.onNavigateToSettings).toHaveBeenCalledWith('rooms');
        fireEvent.click(toggle);
        expect(screen.queryByText('Add a facility license')).toBeNull();
    });

    it('hides the setup steps once every step is done', () => {
        show({
            facilitySetup: { loading: false, hasLicenses: true, hasRooms: true, hasStrains: true },
            onNavigateToSettings: vi.fn(),
        });
        expect(screen.queryByRole('button', { name: /Set up your facility/ })).toBeNull();
    });

    it('falls back to the generic prompts without a workspace', () => {
        const props = show({ workspace: null });
        expect(screen.queryByRole('region', { name: 'Recommended workspace' })).toBeNull();
        for (const text of ['Start a trim session', 'Plan a harvest', 'Plant new clones', 'Schedule an IPM task']) {
            expect(button(text)).toBeTruthy();
        }
        fireEvent.click(button('Plan a harvest'));
        expect(props.onSend).toHaveBeenCalledWith('Plan a harvest');
    });

    it('lets the widget grid take the surface while customizing', () => {
        show({ widgets: <div data-testid="grid">grid</div>, customizing: true });
        expect(screen.getByTestId('grid')).toBeTruthy();
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Explore all workflows' })).toBeNull();
    });
});
