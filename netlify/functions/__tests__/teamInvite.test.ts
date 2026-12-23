import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendInvitation = vi.fn();
vi.mock('../utils/auth0mgmt', () => ({ sendInvitation: (...a: unknown[]) => sendInvitation(...a) }));

const sendInviteEmail = vi.fn();
vi.mock('../utils/email', () => ({ sendInviteEmail: (...a: unknown[]) => sendInviteEmail(...a) }));

const sql = vi.fn();
vi.mock('../utils/db', () => ({ sql: (...a: unknown[]) => sql(...a) }));

import {
    applyProfilePermissions,
    displayCompanyName,
    inviteTeamMember,
    parseProfilePermissions,
    profilePermissionFields,
} from '../utils/teamInvite';

const sqlText = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?').replace(/\s+/g, ' ').trim();

const base = { email: 'jmodrusic@properbrands.com', name: 'Jacob Modrusic', companyId: 'c1', inviterUserId: 'u1' };

beforeEach(() => {
    sendInvitation.mockReset();
    sendInviteEmail.mockReset();
    sql.mockReset();
    sql.mockResolvedValue({ rows: [{ company_name: 'Proper Cannabis', inviter_name: 'Will Parkhurst' }] });
    process.env.APP_PUBLIC_URL = 'https://proper.neurocann.app';
    delete process.env.VITE_MANIFEST_DEPLOY_NAME;
    delete process.env.APP_CONTACT_EMAIL;
});

describe('inviteTeamMember', () => {
    it('emails the set-password link with company, inviter and sign-in URL', async () => {
        sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://login.neurocann.app/u/reset-verify?ticket=t' });
        sendInviteEmail.mockResolvedValue({ success: true });

        const r = await inviteTeamMember(base);

        expect(r).toEqual({ success: true, inviteUrl: 'https://login.neurocann.app/u/reset-verify?ticket=t', emailed: true, emailError: undefined });
        expect(sendInviteEmail).toHaveBeenCalledWith({
            to: 'jmodrusic@properbrands.com',
            inviteUrl: 'https://login.neurocann.app/u/reset-verify?ticket=t',
            memberName: 'Jacob Modrusic',
            inviterName: 'Will Parkhurst',
            companyName: 'Proper Cannabis',
            appUrl: 'https://proper.neurocann.app',
            pickerUrl: undefined,
            replyTo: undefined,
        });
    });

    it('still returns the link when the email fails', async () => {
        sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://x/t' });
        sendInviteEmail.mockResolvedValue({ success: false, error: 'Forbidden: sender not verified' });

        const r = await inviteTeamMember(base);

        expect(r).toMatchObject({ success: true, inviteUrl: 'https://x/t', emailed: false, emailError: 'Forbidden: sender not verified' });
    });

    it('sends nothing when Auth0 refuses', async () => {
        sendInvitation.mockResolvedValue({ success: false, error: 'Invites aren’t set up' });

        const r = await inviteTeamMember(base);

        expect(r).toEqual({ success: false, error: 'Invites aren’t set up', emailed: false });
        expect(sendInviteEmail).not.toHaveBeenCalled();
    });

    it('does not email when an existing login gets no link', async () => {
        sendInvitation.mockResolvedValue({ success: true });
        expect(await inviteTeamMember(base)).toEqual({ success: true, emailed: false });
        expect(sendInviteEmail).not.toHaveBeenCalled();
    });

    it('sends the email even if the name lookup fails', async () => {
        sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://x/t' });
        sendInviteEmail.mockResolvedValue({ success: true });
        sql.mockRejectedValue(new Error('db down'));

        expect((await inviteTeamMember(base)).emailed).toBe(true);
        expect(sendInviteEmail.mock.calls[0][0]).toMatchObject({ companyName: undefined, inviterName: undefined });
    });
});

it('adds the picker section and reply-to on a picker deploy', async () => {
    process.env.VITE_MANIFEST_DEPLOY_NAME = 'Proper Cannabis';
    process.env.APP_CONTACT_EMAIL = 'will@neurocann.app';
    process.env.APP_PUBLIC_URL = 'https://proper.neurocann.app/';
    sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://x/t' });
    sendInviteEmail.mockResolvedValue({ success: true });

    await inviteTeamMember(base);

    expect(sendInviteEmail.mock.calls[0][0]).toMatchObject({
        appUrl: 'https://proper.neurocann.app',
        pickerUrl: 'https://proper.neurocann.app/manifest',
        replyTo: 'will@neurocann.app',
    });
});

describe('permission fields propagate through the invite (plan §2.6)', () => {
    const perms = { licenseScope: ['CUL00001'], canViewFinancials: true, metrcWriteSeatRequested: true };

    it('stamps the profile, mirrors read scope to a linked user, and reports permissionsApplied', async () => {
        sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://x/t' });
        sendInviteEmail.mockResolvedValue({ success: true });
        sql.mockReset();
        sql.mockResolvedValueOnce({ rows: [{ user_id: 'u9' }] })                       // UPDATE trimmer_profiles … RETURNING user_id
            .mockResolvedValueOnce({ rows: [] })                                       // UPDATE users
            .mockResolvedValue({ rows: [{ company_name: 'Proper Cannabis', inviter_name: 'Will' }] });

        const r = await inviteTeamMember({ ...base, profileId: 'p1', permissions: perms });

        expect(r).toMatchObject({ success: true, emailed: true, permissionsApplied: true });
        const profileUpdate = sql.mock.calls[0];
        expect(sqlText(profileUpdate)).toContain('UPDATE trimmer_profiles SET license_scope = CASE WHEN ? THEN ?::text[] ELSE license_scope END, can_view_financials = CASE WHEN ? THEN ? ELSE can_view_financials END, metrc_write_seat_requested = CASE WHEN ? THEN ? ELSE metrc_write_seat_requested END WHERE id = ? AND company_id = ? RETURNING user_id');
        expect(profileUpdate.slice(1)).toEqual([true, ['CUL00001'], true, true, true, true, 'p1', 'c1']);
        const userUpdate = sql.mock.calls[1];
        expect(sqlText(userUpdate)).toContain('UPDATE users SET license_scope = CASE WHEN ? THEN ?::text[] ELSE license_scope END, can_view_financials = CASE WHEN ? THEN ? ELSE can_view_financials END');
        expect(sqlText(userUpdate)).not.toContain('metrc_write_seat'); // the paid seat is never set here
        expect(userUpdate.slice(1)).toEqual([true, ['CUL00001'], true, true, 'u9', 'c1']);
    });

    it('does not touch users for an unaccepted invite (no user_id) and skips untouched columns', async () => {
        sql.mockReset();
        sql.mockResolvedValueOnce({ rows: [{ user_id: null }] });
        expect(await applyProfilePermissions('p1', 'c1', { licenseScope: null })).toEqual({ applied: true });
        expect(sql).toHaveBeenCalledTimes(1);
        expect(sql.mock.calls[0].slice(1)).toEqual([true, null, false, false, false, false, 'p1', 'c1']);
    });

    it('only the seat request changes nothing on users', async () => {
        sql.mockReset();
        sql.mockResolvedValueOnce({ rows: [{ user_id: 'u9' }] });
        expect(await applyProfilePermissions('p1', 'c1', { metrcWriteSeatRequested: true })).toEqual({ applied: true });
        expect(sql).toHaveBeenCalledTimes(1);
    });

    it('reports migration_pending before migration 074 instead of failing the invite', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://x/t' });
        sendInviteEmail.mockResolvedValue({ success: true });
        sql.mockReset();
        sql.mockRejectedValueOnce(Object.assign(new Error('column "license_scope" does not exist'), { code: '42703' }))
            .mockResolvedValue({ rows: [{ company_name: 'Proper Cannabis', inviter_name: 'Will' }] });

        const r = await inviteTeamMember({ ...base, profileId: 'p1', permissions: perms });
        expect(r).toMatchObject({ success: true, emailed: true, permissionsApplied: false });
        expect(sendInvitation).toHaveBeenCalled();
        warn.mockRestore();
    });

    it('leaves permissionsApplied unset when no permissions were given', async () => {
        sendInvitation.mockResolvedValue({ success: true, inviteUrl: 'https://x/t' });
        sendInviteEmail.mockResolvedValue({ success: true });
        const r = await inviteTeamMember(base);
        expect(r).not.toHaveProperty('permissionsApplied');
    });
});

describe('parseProfilePermissions', () => {
    it('accepts the three optional fields and flags director-only ones', () => {
        expect(parseProfilePermissions({ name: 'x' })).toEqual({ ok: true, value: {}, provided: false, needsDirector: false });
        expect(parseProfilePermissions({ licenseScope: ['A', ''] })).toEqual({ ok: true, value: { licenseScope: ['A'] }, provided: true, needsDirector: false });
        expect(parseProfilePermissions({ licenseScope: null, canViewFinancials: false })).toEqual({
            ok: true, value: { licenseScope: null, canViewFinancials: false }, provided: true, needsDirector: true,
        });
        expect(parseProfilePermissions({ metrcWriteSeatRequested: true })).toMatchObject({ ok: true, needsDirector: true });
    });

    it('rejects malformed values', () => {
        expect(parseProfilePermissions({ licenseScope: 'CUL1' })).toMatchObject({ ok: false });
        expect(parseProfilePermissions({ licenseScope: [1] })).toMatchObject({ ok: false });
        expect(parseProfilePermissions({ canViewFinancials: 'yes' })).toMatchObject({ ok: false });
    });
});

describe('profilePermissionFields', () => {
    it('maps the joined row to the wire fields with safe defaults', () => {
        expect(profilePermissionFields({})).toEqual({
            licenseScope: null, canViewFinancials: false, metrcWriteSeatRequested: false, metrcWriteSeat: false, metrcSeatGrantedAt: null,
        });
        expect(profilePermissionFields({
            license_scope: ['CUL1'], can_view_financials: true, metrc_write_seat_requested: true, metrc_write_seat: true, metrc_seat_granted_at: '2026-12-01T00:00:00.000Z',
        })).toEqual({
            licenseScope: ['CUL1'], canViewFinancials: true, metrcWriteSeatRequested: true, metrcWriteSeat: true, metrcSeatGrantedAt: '2026-12-01T00:00:00.000Z',
        });
    });
});

describe('displayCompanyName', () => {
    it('keeps a real company name', () => {
        expect(displayCompanyName('Proper Cannabis')).toBe('Proper Cannabis');
    });

    it('swaps auto-provisioned names for the deploy name', () => {
        process.env.VITE_MANIFEST_DEPLOY_NAME = 'Proper Cannabis';
        expect(displayCompanyName('My Company')).toBe('Proper Cannabis');
        expect(displayCompanyName('will@neurocann.app')).toBe('Proper Cannabis');
        expect(displayCompanyName(null)).toBe('Proper Cannabis');
    });

    it('returns undefined when there is nothing better', () => {
        expect(displayCompanyName('My Company')).toBeUndefined();
    });
});
