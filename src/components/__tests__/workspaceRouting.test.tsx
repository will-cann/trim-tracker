import { StrictMode, type PropsWithChildren } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UpdateProfilePayload, UserProfile } from '../../types/definitions';
import App from '../../App';

// Keep the real auth/profile state, task loader, sidebar, AI launchpad and editor.
// Stub sign-in, network access and the destinations beyond the launchpad.
const fixture = vi.hoisted(() => {
    vi.stubEnv('VITE_DEV_BYPASS_AUTH', 'false');
    return {
        identity: { sub: 'auth0|member', email: 'member@example.com' },
        token: vi.fn<() => Promise<string>>(),
        profile: {} as UserProfile,
        update: vi.fn<(patch: UpdateProfilePayload) => Promise<UserProfile>>(),
        tasks: vi.fn<() => Promise<{ assignedToUserId: string; status: string }[]>>(),
    };
});
vi.mock('@auth0/auth0-react', () => {
    return {
        Auth0Provider: ({ children }: PropsWithChildren) => children,
        useAuth0: () => ({ user: fixture.identity, isAuthenticated: true, isLoading: false, getAccessTokenSilently: fixture.token }),
    };
});
vi.mock('../../services/apiService', () => ({
    apiService: {
        setAuthToken: vi.fn(), syncUser: async () => ({}),
        getProfile: async () => fixture.profile, updateProfile: fixture.update,
        getSession: async () => null, getTrimmerProfiles: async () => [], getHarvests: async () => [],
        getCompletedSessions: async () => [], getMyLicenses: async () => [], getPlantMap: async () => ({}),
        getTasks: fixture.tasks, getStrains: async () => [], getRooms: async () => [],
        getAllLicenses: async () => [], getTagSettings: async () => ({}),
        getMetrcSyncStatus: async () => null, getMetrcConnection: async () => null,
    },
}));
vi.mock('../../contexts/BillingContext', () => ({
    BillingProvider: ({ children }: PropsWithChildren) => children,
    useBilling: () => ({ status: null, loading: false }),
}));
vi.mock('../../contexts/AmbientContext', () => ({
    AmbientProvider: ({ children }: PropsWithChildren) => children,
    useAmbient: () => ({ registerInterceptHandler: () => undefined }),
}));
vi.mock('../../hooks/useConversationHistory', () => ({ useConversationHistory: () => ({ conversations: [] }) }));
vi.mock('../ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../TasksPanel', () => ({ TasksPanel: () => <h2>Tasks destination</h2> }));
vi.mock('../PlantMap/PlantMapDashboard', () => ({ PlantMapDashboard: () => <h2>Plants destination</h2> }));
vi.mock('../Reports/ReportsDashboard', () => ({ ReportsDashboard: () => <h2>Reports destination</h2> }));

const rail = () => Array.from(document.querySelectorAll('.sidebar-rail-nav .sidebar-label'), el => el.textContent);
// The sidebar is grouped, so a personal workspace marks its pin instead of moving it to the top.
const pinned = () => Array.from(document.querySelectorAll('.sidebar-rail-nav [data-pinned] .sidebar-label'), el => el.textContent);
const app = <StrictMode><App /></StrictMode>;
const launch = (name: string) => screen.findByRole('button', { name: `Open ${name}` });
const change = () => fireEvent.click(screen.getByRole('button', { name: 'Change recommended workspace' }));

beforeEach(() => {
    fixture.identity = { sub: 'auth0|member', email: 'member@example.com' };
    fixture.token.mockReset().mockResolvedValue('test');
    fixture.profile = {
        userId: 'member', email: fixture.identity.email, name: 'Sam', displayName: null,
        title: null, avatarUrl: null, role: 'admin', departments: [], workPreferences: null,
        company: { id: 'company', name: 'Farm' }, editable: true, canEditCompany: true,
    };
    fixture.update.mockReset().mockImplementation(async ({ workPreferences }) => ({ ...fixture.profile, workPreferences }));
    fixture.tasks.mockReset().mockResolvedValue([]);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/');
});
afterAll(() => vi.unstubAllEnvs());

describe('workspace routing', () => {
    it('keeps a confident grow-floor member on AI and opens their recommendation in one click even offline', async () => {
        Object.assign(fixture.profile, { role: 'technician', departments: ['cultivation'], canEditCompany: false });
        fixture.update.mockRejectedValue(new Error('offline'));
        render(app);
        const open = await launch('Plants');
        expect(rail()).toEqual(['Log issue', 'Plants', 'Tasks', 'Harvest day']);
        expect(fixture.update).toHaveBeenCalledExactlyOnceWith({ workPreferences: { focus: 'cultivation', home: 'plant-map' } });
        fireEvent.click(open);
        expect(screen.getByText('Plants destination')).toBeTruthy();
        expect(fixture.update).toHaveBeenCalledTimes(1);
    });

    it('only remembers an ambiguous suggestion on deliberate launch, never on display or cancel', async () => {
        fixture.tasks.mockResolvedValue([
            { assignedToUserId: 'other', status: 'pending' },
            { assignedToUserId: 'member', status: 'completed' },
            { assignedToUserId: 'member', status: 'cancelled' },
        ]);
        render(app);
        await launch('Reports');
        expect(pinned()).toContain('Reports');
        change();
        expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(fixture.update).not.toHaveBeenCalled();
        fireEvent.click(await launch('Reports'));
        expect(screen.getByText('Reports destination')).toBeTruthy();
        expect(fixture.update).toHaveBeenCalledExactlyOnceWith({ workPreferences: { focus: 'operations', home: 'reports' } });
    });

    it('waits for open work assigned to the database member, not the Auth0 subject', async () => {
        let resolve!: (tasks: { assignedToUserId: string; status: string }[]) => void;
        fixture.tasks.mockReturnValue(new Promise(done => { resolve = done; }));
        await act(async () => { render(app); });
        expect(screen.queryByRole('region', { name: 'Recommended workspace' })).toBeNull();
        await act(async () => resolve([{ assignedToUserId: 'member', status: 'in_progress' }]));
        await launch('Tasks');
        expect(pinned()).toContain('Tasks');
        expect(fixture.update).toHaveBeenCalledExactlyOnceWith({ workPreferences: { focus: 'crew', home: 'tasks' } });
    });

    it.each(['skipped', undefined] as const)('offers a neutral launch without reordering or saving for %s', async workPreferences => {
        fixture.profile.workPreferences = workPreferences;
        render(app);
        const open = await launch('Tasks');
        expect(rail().slice(0, 3)).toEqual(['Log issue', 'Plants', 'Harvest']);
        expect(pinned()).toEqual([]);
        expect(Boolean(screen.queryByRole('button', { name: 'Change recommended workspace' }))).toBe(workPreferences === 'skipped');
        fireEvent.click(open);
        expect(screen.getByText('Tasks destination')).toBeTruthy();
        expect(fixture.update).not.toHaveBeenCalled();
    });

    it('suggests a known department to an existing member without overwriting a skip or changing the rail', async () => {
        Object.assign(fixture.profile, { workPreferences: 'skipped', departments: ['cultivation'], role: 'director' });
        render(app);
        const open = await launch('Plants');
        expect(rail().slice(0, 3)).toEqual(['Log issue', 'Plants', 'Harvest']);
        expect(pinned()).toEqual([]);
        fireEvent.click(open);
        expect(screen.getByText('Plants destination')).toBeTruthy();
        expect(fixture.update).not.toHaveBeenCalled();
    });

    it('opens AI Home on a new sign-in even when the same member left this tab in another module', async () => {
        sessionStorage.setItem('currentView:company:member', 'reports');
        fixture.profile.workPreferences = { focus: 'cultivation', home: 'plant-map' };
        render(app);
        await launch('Plants');
        expect(sessionStorage.getItem('currentView:company:member')).toBe('ai');
        expect(fixture.update).not.toHaveBeenCalled();
    });

    it.each(['ai', 'plant-map'] as const)('uses an existing %s choice as a shortcut and resumes the tab on reload', async home => {
        fixture.profile.workPreferences = { focus: 'cultivation', home };
        const view = render(app);
        fireEvent.click(await launch('Plants'));
        expect(screen.getByText('Plants destination')).toBeTruthy();
        view.unmount();
        vi.stubGlobal('performance', { getEntriesByType: () => [{ type: 'reload' }], now: () => Date.now() });
        render(app);
        await screen.findByText('Plants destination');
        expect(fixture.update).not.toHaveBeenCalled();
    });

    it('waits for the new account’s token before requesting its facility data', async () => {
        const view = render(app);
        await launch('Reports');
        fixture.tasks.mockClear();
        let finish!: (token: string) => void;
        fixture.token.mockReturnValue(new Promise(done => { finish = done; }));
        fixture.identity = { sub: 'auth0|other', email: 'other@example.com' };
        fixture.profile = { ...fixture.profile, userId: 'other', role: 'technician', departments: ['cultivation'] };
        view.rerender(<StrictMode><App /></StrictMode>);
        expect(fixture.tasks).not.toHaveBeenCalled();
        expect(screen.queryByRole('region', { name: 'Recommended workspace' })).toBeNull();
        await act(async () => finish('other'));
        await launch('Plants');
        expect(rail()).not.toContain('Reports');
        expect(fixture.tasks).toHaveBeenCalled();
    });

    it.each(['background', 'editor'])('does not let a late %s response change a different account', async source => {
        fixture.profile.departments = ['cultivation'];
        if (source === 'editor') fixture.profile.workPreferences = { focus: 'cultivation', home: 'plant-map' };
        const firstMember = fixture.profile;
        let finish!: (profile: UserProfile) => void;
        fixture.update.mockReturnValueOnce(new Promise(done => { finish = done; }));
        const view = render(app);
        await launch('Plants');
        if (source === 'editor') {
            change();
            fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        }
        fixture.identity = { sub: 'auth0|other', email: 'other@example.com' };
        fixture.profile = { ...fixture.profile, userId: 'other', workPreferences: { focus: 'crew', home: 'tasks' } };
        view.rerender(<StrictMode><App /></StrictMode>);
        await launch('Tasks');
        await act(async () => finish({ ...firstMember, workPreferences: { focus: 'cultivation', home: 'plant-map' } }));
        expect(pinned()).toContain('Tasks');
        expect(fixture.update).toHaveBeenCalledTimes(1);
    });

    it('honors a Settings deep link and returns to AI after explicitly personalizing from Profile', async () => {
        window.history.replaceState({}, '', '/settings?section=profile');
        fixture.profile.departments = ['cultivation'];
        render(app);
        const personalize = await screen.findByRole('button', { name: 'Personalize workspace' });
        await waitFor(() => expect(personalize.hasAttribute('disabled')).toBe(false));
        fireEvent.click(personalize);
        expect(fixture.update).not.toHaveBeenCalled();
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'crew' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await launch('Tasks');
        expect(pinned()).toContain('Tasks');
        expect(fixture.update).toHaveBeenCalledExactlyOnceWith({ workPreferences: { focus: 'crew', home: 'tasks' } });
    });
});
