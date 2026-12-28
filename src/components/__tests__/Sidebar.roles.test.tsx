/** Sidebar rail per role: the short grow-floor list vs the full director list. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const authMock = vi.hoisted(() => ({ user: null as null | { id: string; email: string; role?: string; departments?: string[] }, logout: vi.fn() }));
vi.mock('../../contexts/authContext', () => ({ useAuth: () => authMock }));

import { Sidebar } from '../Sidebar';

const railLabels = () => Array.from(document.querySelectorAll('.sidebar-rail-nav .sidebar-label')).map(el => el.textContent);

afterEach(cleanup);

describe('Sidebar by role', () => {
    it('cultivation technician: Log issue, Plants, Tasks, Harvest day only', () => {
        authMock.user = { id: 'u1', email: 't@x.com', role: 'technician', departments: ['cultivation'] };
        const onLog = vi.fn();
        const onView = vi.fn();
        render(<Sidebar currentView="ai" onViewChange={onView} onNewConversation={() => undefined} onLogPlantIssue={onLog} />);
        expect(railLabels()).toEqual(['Log issue', 'Plants', 'Tasks', 'Harvest day']);

        fireEvent.click(screen.getByRole('button', { name: 'Log plant issue' }));
        expect(onLog).toHaveBeenCalledTimes(1);
        expect(onView).not.toHaveBeenCalled();

        fireEvent.click(screen.getByTitle('Harvest day'));
        expect(onView).toHaveBeenCalledWith('harvest-day');
        expect(screen.getByTitle('Settings')).toBeTruthy();
    });

    it('director: full list with the Log issue shortcut first and no Harvest day shortcut', () => {
        authMock.user = { id: 'u2', email: 'd@x.com', role: 'director', departments: [] };
        render(<Sidebar currentView="ai" onViewChange={() => undefined} onNewConversation={() => undefined} onLogPlantIssue={() => undefined} />);
        const labels = railLabels();
        expect(labels[0]).toBe('Log issue');
        expect(labels).toEqual(expect.arrayContaining(['Plants', 'Harvest', 'Trim', 'Packages', 'SOPs', 'Ordering', 'Supplies', 'Tasks', 'Reports']));
        expect(labels).not.toContain('Harvest day');
    });

    it('hides the Log issue shortcut when no handler is wired (e.g. a trim-only technician)', () => {
        authMock.user = { id: 'u3', email: 'x@x.com', role: 'technician', departments: ['trim'] };
        render(<Sidebar currentView="ai" onViewChange={() => undefined} onNewConversation={() => undefined} />);
        expect(railLabels()).toEqual(['Trim', 'SOPs', 'Supplies', 'Tasks']);
        expect(screen.queryByRole('button', { name: 'Log plant issue' })).toBeNull();
    });
});
