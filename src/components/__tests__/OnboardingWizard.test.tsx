import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FOCUSES, shortcuts, type Focus } from '../../../shared/workspace';
import { savedWorkspace, railViews } from '../../lib/workspace';
import type { UpdateProfilePayload, UserProfile } from '../../types/definitions';
import { OnboardingWizard } from '../OnboardingWizard';

const update = vi.hoisted(() => vi.fn<(p: UpdateProfilePayload) => Promise<UserProfile>>());
vi.mock('../../services/apiService', () => ({ apiService: { updateProfile: update } }));

const profile: UserProfile = {
    userId: 'member', name: 'Dana Fields', displayName: null, avatarUrl: null, title: null,
    email: 'dana@example.com', role: 'admin', departments: [], company: { id: 'facility', name: 'Field' },
    canEditCompany: true, editable: true, workPreferences: null,
};

function setup(overrides: Partial<UserProfile> = {}, editing = false) {
    const member = { ...profile, ...overrides };
    const onExit = vi.fn();
    const onSaved = vi.fn();
    update.mockImplementation(async patch => ({ ...member, ...patch }));
    render(<OnboardingWizard profile={member} editing={editing}
        onExit={onExit} onSaved={onSaved} />);
    return { onExit, onSaved };
}
const click = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const picker = () => screen.getByRole<HTMLSelectElement>('combobox');
const choose = (value: string) => fireEvent.change(picker(), { target: { value } });
afterEach(() => { cleanup(); update.mockReset(); });

describe('Personal workspace', () => {
    it('asks one question with no assumed role and saves a suggestion without a setup action', async () => {
        const { onSaved } = setup({ role: 'technician', departments: ['trim', 'lab'], canEditCompany: false });
        expect(screen.getByRole('combobox', { name: 'What do you work on most?' })).toBe(picker());
        expect(picker().value).toBe('');
        expect(Array.from(picker().options).filter(option => !option.disabled).map(option => option.text))
            .toEqual(Object.values(FOCUSES).map(focus => focus.label));
        expect(screen.getByText(/suggest a workflow on Home/)).toBeTruthy();
        expect(screen.queryByText(/open|start screen/i)).toBeNull();
        expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Skip for now' })]);
        expect(update).not.toHaveBeenCalled();
        choose('trim');
        await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({
            workPreferences: { focus: 'trim', home: 'dashboard' },
        })));
        expect(update).toHaveBeenCalledWith({ workPreferences: { focus: 'trim', home: 'dashboard' } });
    });

    it('edits the Home shortcut on a separate screen and preserves the rail', async () => {
        const { onSaved } = setup({ workPreferences: { focus: 'trim', home: 'dashboard' } }, true);
        expect(picker().value).toBe('trim');
        choose('cultivation');
        expect(screen.getByText('Shortcut on Home: Plants')).toBeTruthy();
        click(/Choose a different shortcut/);
        expect(screen.getByRole('combobox', { name: /Which shortcut do you want on Home/ })).toBe(picker());
        expect(picker().value).toBe('plant-map');
        choose('harvests');
        click(/Back to role/);
        expect(picker().value).toBe('cultivation');
        expect(screen.getByText('Shortcut on Home: Harvest')).toBeTruthy();
        expect(update).not.toHaveBeenCalled();
        click(/^Save$/);
        await waitFor(() => expect(onSaved).toHaveBeenCalled());
        const workspace = savedWorkspace(onSaved.mock.calls[0][0]);
        expect(workspace).toEqual({ focus: 'cultivation', home: 'harvests', pins: ['harvests', 'plant-map', 'tasks'] });
        const rail = railViews(profile, workspace?.pins);
        expect(rail.slice(0, 3)).toEqual(workspace?.pins);
        expect(rail.sort()).toEqual(railViews(profile).sort());
    });

    it('lets users save a role without customizing and checks access before recommending a shortcut', async () => {
        const { onSaved } = setup({ role: 'technician', departments: [], canEditCompany: false }, true);
        expect(picker().value).toBe('');
        choose('operations');
        click(/^Save$/);
        await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
        expect(update).toHaveBeenCalledWith({ workPreferences: { focus: 'operations', home: 'tasks' } });
    });

    it('keeps the saved shortcut selected and retries an edit without losing its new value', async () => {
        const { onSaved } = setup({ workPreferences: { focus: 'cultivation', home: 'tasks' } }, true);
        click(/Choose a different shortcut/);
        expect(picker().value).toBe('tasks');
        choose('plant-map');
        update.mockRejectedValueOnce(new Error('offline'));
        click(/^Save$/);
        await screen.findByRole('alert');
        expect(picker().value).toBe('plant-map');
        click(/Try again/);
        await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
        expect(update).toHaveBeenNthCalledWith(2, { workPreferences: { focus: 'cultivation', home: 'plant-map' } });
    });

    it('saves skip to the account and leaves existing choices untouched on cancel', async () => {
        const { onSaved } = setup();
        click(/Skip for now/);
        await waitFor(() => expect(onSaved).toHaveBeenCalled());
        expect(update).toHaveBeenCalledWith({ workPreferences: 'skipped' });
        cleanup();
        const { onExit } = setup({ workPreferences: { focus: 'lab', home: 'ai' } }, true);
        expect(picker().value).toBe('lab');
        choose('crew');
        click(/Cancel/);
        expect(onExit).toHaveBeenCalled();
        expect(update).toHaveBeenCalledTimes(1);
    });

    it('keeps the selection on failure and focuses retry', async () => {
        const { onSaved } = setup();
        update.mockRejectedValueOnce(new Error('offline'));
        choose('procurement');
        await screen.findByRole('alert');
        expect(onSaved).not.toHaveBeenCalled();
        expect(picker().value).toBe('procurement');
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' }));
        click(/Try again/);
        await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
        expect(update).toHaveBeenNthCalledWith(2, { workPreferences: { focus: 'procurement', home: 'ordering' } });
    });

    it('can continue without saving when even skip fails', async () => {
        const { onExit, onSaved } = setup();
        update.mockRejectedValueOnce(new Error('offline'));
        click(/Skip for now/);
        await screen.findByRole('alert');
        click(/Continue without saving/);
        expect(onExit).toHaveBeenCalledOnce();
        expect(update).toHaveBeenCalledOnce();
        expect(onSaved).not.toHaveBeenCalled();
    });

    it('limits the shortcut picker to the grow-floor rail for cultivation technicians', () => {
        const member = { ...profile, role: 'technician', departments: ['cultivation'], canEditCompany: false };
        setup(member, true);
        expect(railViews(member)).toEqual(['plant-map', 'tasks', 'harvest-day']);
        choose('cultivation');
        click(/Choose a different shortcut/);
        expect(Array.from(picker().options, option => option.value)).toEqual(railViews(member));
    });

    it('rechecks changed access, honors feature flags and always fills three distinct allowed slots', () => {
        const technician = { role: 'technician', departments: [] };
        for (const focus of Object.keys(FOCUSES) as Focus[]) {
            expect(shortcuts(focus, technician, false).sort()).toEqual(['sops', 'supplies', 'tasks']);
        }
        expect(shortcuts('lab', profile, false)).not.toContain('extractions');
        expect(shortcuts('lab', profile, true)[0]).toBe('extractions');
        const workspace = savedWorkspace({ ...profile, ...technician, workPreferences: { focus: 'operations', home: 'reports' } });
        expect(workspace?.home).toBe('tasks');
        expect(workspace?.pins).not.toContain('reports');
    });
});
