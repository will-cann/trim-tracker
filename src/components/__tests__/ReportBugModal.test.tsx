/**
 * "Report a bug" modal: Send stays disabled until something is typed, the
 * submission carries the chosen severity plus the silent context, the
 * thank-you shows the reference, and a server error is shown inline.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/ReportBugModal.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ reportBug: vi.fn() }));
vi.mock('../../services/apiService', () => ({ apiService: api }));

import { ReportBugModal } from '../ReportBugModal';
import { Sidebar } from '../Sidebar';
import { recordApiFailure, clearClientErrors } from '../../lib/clientErrorLog';
import { setCurrentViewForReports } from '../../lib/bugReport';

const authMock = vi.hoisted(() => ({ user: { id: 'u1', email: 't@x.com', role: 'technician', departments: ['trim'] }, logout: vi.fn(), profile: null }));
vi.mock('../../contexts/authContext', () => ({ useAuth: () => authMock }));

beforeEach(() => {
    api.reportBug.mockReset();
    clearClientErrors();
});
afterEach(cleanup);

describe('ReportBugModal', () => {
    it('renders nothing while closed', () => {
        render(<ReportBugModal isOpen={false} onClose={() => undefined} />);
        expect(screen.queryByRole('form', { name: 'Report a bug' })).toBeNull();
    });

    it('sends the description, expectation, severity and silent context, then shows the reference', async () => {
        api.reportBug.mockResolvedValue({ id: 'r1', reference: 'BR-3F9A2C1D', createdAt: '2026-12-31T15:00:00.000Z' });
        setCurrentViewForReports('harvests');
        recordApiFailure('/.netlify/functions/update-harvest', 500);
        const onReported = vi.fn();
        render(<ReportBugModal isOpen onClose={() => undefined} onReported={onReported} />);

        const send = screen.getByRole('button', { name: 'Send report' }) as HTMLButtonElement;
        expect(send.disabled).toBe(true);
        fireEvent.change(screen.getByLabelText(/What happened\?/), { target: { value: '  Save did nothing  ' } });
        fireEvent.change(screen.getByLabelText(/What did you expect\?/), { target: { value: 'The harvest to save' } });
        fireEvent.click(screen.getByLabelText(/Blocking/));
        expect(send.disabled).toBe(false);
        fireEvent.click(send);

        await waitFor(() => expect(api.reportBug).toHaveBeenCalledTimes(1));
        const sent = api.reportBug.mock.calls[0][0];
        expect(sent).toMatchObject({ description: 'Save did nothing', expected: 'The harvest to save', severity: 'blocking', source: 'form', screenshot: null });
        expect(sent.context).toMatchObject({ currentView: 'harvests', recentErrors: [{ kind: 'api', status: 500 }] });
        expect(sent.context.viewport).toMatch(/^\d+x\d+$/);

        expect(await screen.findByText('BR-3F9A2C1D')).toBeTruthy();
        expect(onReported).toHaveBeenCalledWith(expect.objectContaining({ reference: 'BR-3F9A2C1D' }));
        setCurrentViewForReports(null);
    });

    it('shows the captured page, includes it by default, and drops it when unticked', async () => {
        api.reportBug.mockResolvedValue({ id: 'r1', reference: 'BR-00000001', createdAt: '2026-12-31T15:00:00.000Z' });
        const auto = { mediaType: 'image/jpeg', data: 'QUJD', width: 1600, height: 900, previewUrl: 'blob:auto' };
        const { unmount } = render(<ReportBugModal isOpen onClose={() => undefined} autoScreenshot={auto} />);

        const img = screen.getByAltText(/captured when the form opened/) as HTMLImageElement;
        expect(img.src).toBe('blob:auto');
        const toggle = screen.getByLabelText(/Include screenshot/) as HTMLInputElement;
        expect(toggle.checked).toBe(true);
        expect(screen.getByRole('button', { name: /Use a different image/ })).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Back to captured/ })).toBeNull();

        fireEvent.change(screen.getByLabelText(/What happened\?/), { target: { value: 'Blank page' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
        await waitFor(() => expect(api.reportBug).toHaveBeenCalledTimes(1));
        expect(api.reportBug.mock.calls[0][0].screenshot).toEqual({ mediaType: 'image/jpeg', data: 'QUJD', width: 1600, height: 900, origin: 'auto' });
        unmount();

        api.reportBug.mockClear();
        render(<ReportBugModal isOpen onClose={() => undefined} autoScreenshot={auto} />);
        fireEvent.click(screen.getByLabelText(/Include screenshot/));
        fireEvent.change(screen.getByLabelText(/What happened\?/), { target: { value: 'Blank page' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
        await waitFor(() => expect(api.reportBug).toHaveBeenCalledTimes(1));
        expect(api.reportBug.mock.calls[0][0].screenshot).toBeNull();
    });

    it('offers an upload when the page could not be captured', () => {
        render(<ReportBugModal isOpen onClose={() => undefined} autoScreenshot={null} />);
        expect(screen.queryByLabelText(/Include screenshot/)).toBeNull();
        expect(screen.getByRole('button', { name: /Add a screenshot/ })).toBeTruthy();
        expect(screen.getByText(/could not capture the page automatically/)).toBeTruthy();
    });

    it('shows a server error inline and keeps the form', async () => {
        api.reportBug.mockRejectedValue(new Error('Bug reporting is not available yet on this server (migration 078 pending).'));
        render(<ReportBugModal isOpen onClose={() => undefined} />);
        fireEvent.change(screen.getByLabelText(/What happened\?/), { target: { value: 'Broken' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
        expect((await screen.findByRole('alert')).textContent).toMatch(/migration 078/);
        expect(screen.getByRole('form', { name: 'Report a bug' })).toBeTruthy();
    });
});

describe('Sidebar entry', () => {
    it('offers Report a bug to every role when wired', () => {
        const onReportBug = vi.fn();
        render(<Sidebar currentView="ai" onViewChange={() => undefined} onNewConversation={() => undefined} onReportBug={onReportBug} />);
        fireEvent.click(screen.getByRole('button', { name: 'Report a bug' }));
        expect(onReportBug).toHaveBeenCalledTimes(1);
    });
});
