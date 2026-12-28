/**
 * Settings → Profile: renders the loaded profile, only sends changed fields
 * on save, pushes the saved profile into the auth context, and hides the
 * company rename from non-directors. Also the initials fallback.
 *
 * Run with:
 *     npx vitest run src/components/__tests__/ProfileSection.test.tsx
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import type { UserProfile } from '../../types/definitions';

const auth = vi.hoisted(() => ({
  user: { id: 'u1', email: 'will@example.com', role: 'director', name: 'Will Cann', picture: 'https://auth0/pic.png' } as Record<string, unknown>,
  profile: null as UserProfile | null,
  applyProfile: vi.fn(),
}));
vi.mock('../../contexts/authContext', () => ({
  AUTH_RETURN_EVENT: 'neurocann:auth-return',
  useAuth: () => ({ user: auth.user, profile: auth.profile, applyProfile: auth.applyProfile, refreshProfile: vi.fn(), loading: false, login: vi.fn(), signup: vi.fn(), logout: vi.fn(), getToken: async () => 'tok' }),
}));

const api = vi.hoisted(() => ({
  getProfile: vi.fn<() => Promise<UserProfile>>(),
  updateProfile: vi.fn<(p: unknown) => Promise<UserProfile>>(),
}));
vi.mock('../../services/apiService', () => ({ apiService: api }));

import { ProfileSection } from '../settings/ProfileSection';
import { initialsFor } from '../ui/UserAvatar';

const director: UserProfile = {
  userId: 'u1', email: 'will@example.com', name: 'Will Cann', displayName: null, title: null, avatarUrl: null,
  role: 'director', company: { id: 'c1', name: 'Green Valley' }, canEditCompany: true, editable: true,
};

beforeEach(() => {
  auth.profile = null;
  auth.applyProfile.mockReset();
  api.getProfile.mockReset();
  api.updateProfile.mockReset();
});
afterEach(cleanup);

describe('initialsFor', () => {
  it('takes first and last initials, falling back to the email', () => {
    expect(initialsFor('Sarah Martinez')).toBe('SM');
    expect(initialsFor('  will ')).toBe('W');
    expect(initialsFor('Mary-Jane van der Berg')).toBe('MB');
    expect(initialsFor(null, 'd.jones@x.com')).toBe('DJ');
    expect(initialsFor('', '')).toBe('');
  });
});

describe('ProfileSection', () => {
  it('shows the loaded profile and saves only what changed, pushing it into the auth context', async () => {
    api.getProfile.mockResolvedValue(director);
    const saved = { ...director, displayName: 'Will', title: 'Head grower', company: { id: 'c1', name: 'Summit Gardens' } };
    api.updateProfile.mockResolvedValue(saved);

    render(<ProfileSection />);
    const name = await screen.findByLabelText('Display name') as HTMLInputElement;
    expect(name.placeholder).toBe('Will Cann');
    expect((screen.getByLabelText('Company name') as HTMLInputElement).value).toBe('Green Valley');
    const save = screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(name, { target: { value: ' Will ' } });
    fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Head grower' } });
    fireEvent.change(screen.getByLabelText('Company name'), { target: { value: 'Summit Gardens' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledTimes(1));
    expect(api.updateProfile).toHaveBeenCalledWith({ displayName: 'Will', title: 'Head grower', companyName: 'Summit Gardens' });
    await screen.findByText('Profile saved.');
    expect(auth.applyProfile).toHaveBeenCalledWith(saved);
    expect((screen.getByLabelText('Company name') as HTMLInputElement).value).toBe('Summit Gardens');
    expect(save.disabled).toBe(true);
  });

  it('shows the company read-only to a technician and refuses an empty company name for a director', async () => {
    api.getProfile.mockResolvedValue({ ...director, role: 'technician', canEditCompany: false });
    render(<ProfileSection />);
    await screen.findByLabelText('Display name');
    expect(screen.queryByRole('textbox', { name: 'Company name' })).toBeNull();
    expect(screen.getByText('Green Valley')).toBeTruthy();
    expect(screen.getByText(/Only a director or admin can rename the company/)).toBeTruthy();
    cleanup();

    api.getProfile.mockResolvedValue(director);
    render(<ProfileSection />);
    const company = await screen.findByLabelText('Company name');
    fireEvent.change(company, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Company name cannot be empty.');
    expect(api.updateProfile).not.toHaveBeenCalled();
  });

  it('stages a picture removal and sends avatar: null', async () => {
    const withPicture = { ...director, avatarUrl: '/.netlify/functions/user-avatar?id=u1&ver=1&exp=2&sig=s' };
    api.getProfile.mockResolvedValue(withPicture);
    api.updateProfile.mockResolvedValue(director);
    render(<ProfileSection />);
    const remove = await screen.findByRole('button', { name: 'Remove' });
    fireEvent.click(remove);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ avatar: null }));
  });

  it('is read-only before migration 076 and surfaces server errors', async () => {
    api.getProfile.mockResolvedValue({ ...director, editable: false });
    render(<ProfileSection />);
    const name = await screen.findByLabelText('Display name') as HTMLInputElement;
    expect(name.disabled).toBe(true);
    expect(screen.getByText(/migration 076 pending/)).toBeTruthy();
    cleanup();

    api.getProfile.mockResolvedValue(director);
    api.updateProfile.mockRejectedValue(new Error('Only a director or admin can rename the company.'));
    render(<ProfileSection />);
    fireEvent.change(await screen.findByLabelText('Job title'), { target: { value: 'Grower' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Only a director or admin can rename the company.');
    expect(auth.applyProfile).not.toHaveBeenCalled();
  });
});
