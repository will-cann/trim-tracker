/**
 * Settings → Profile (manage-profile + user-avatar):
 *   - parseProfilePatch: trimming, clearing, company-name permission, avatar caps
 *   - GET returns the profile with a signed avatar URL, and degrades to
 *     read-only when migration 076 has not run
 *   - PATCH: technicians cannot rename the company; directors can; display
 *     name is mirrored to the roster; pictures are stored / removed
 *   - user-avatar serves bytes for a signed link and refuses forged ones
 *
 * Run with:
 *     npx vitest run netlify/functions/__tests__/manageProfile.test.ts
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Call = { text: string; values: unknown[] };
let calls: Call[] = [];
let responders: Array<{ match: RegExp; rows?: Record<string, unknown>[]; throws?: { code: string } }> = [];
vi.mock('../utils/db', () => ({
    sql: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim();
        calls.push({ text, values });
        for (const r of responders) {
            if (!r.match.test(text)) continue;
            if (r.throws) throw Object.assign(new Error(`pg ${r.throws.code}`), r.throws);
            return { rows: r.rows ?? [] };
        }
        return { rows: [] };
    },
    pool: {},
}));

const auth = { context: { userId: '00000000-0000-4000-8000-00000000000a', companyId: 'c1', role: 'technician', departments: [] } as Record<string, unknown> | null };
vi.mock('../utils/auth', async () => {
    const actual = await vi.importActual<typeof import('../utils/auth')>('../utils/auth');
    return { ...actual, resolveContext: async () => auth.context };
});

import { handler as profileHandler } from '../manage-profile';
import { handler as avatarHandler } from '../user-avatar';
import { parseProfilePatch, canEditCompanyName } from '../utils/profile';
import { avatarUrl, signAvatar, verifyAvatarSignature, resetPhotoUrlSecret, signPhoto } from '../utils/photoUrls';

const USER_ID = '00000000-0000-4000-8000-00000000000a';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const call = async (h: unknown, req: Record<string, unknown>) =>
    (h as (e: unknown, c: unknown) => Promise<{ statusCode: number; headers?: Record<string, string>; body: string; isBase64Encoded?: boolean }>)(
        { headers: { authorization: 'Bearer x' }, queryStringParameters: null, body: null, ...req },
        {},
    );

const profileRow = (over: Record<string, unknown> = {}) => ({
    match: /SELECT u\.id, u\.email, u\.name, u\.display_name, u\.title, u\.role, c\.id AS company_id/,
    rows: [{ id: USER_ID, email: 'will@example.com', name: 'Will Cann', display_name: null, title: null, role: 'technician', company_id: 'c1', company_name: 'Green Valley', ...over }],
});
const avatarVersion = (version: number | null) => ({
    match: /SELECT \(EXTRACT\(EPOCH FROM updated_at\) \* 1000\)::bigint AS version FROM user_avatars/,
    rows: version === null ? [] : [{ version: String(version) }],
});

beforeEach(() => {
    calls = [];
    responders = [];
    auth.context = { userId: USER_ID, companyId: 'c1', role: 'technician', departments: [] };
    process.env.PHOTO_URL_SECRET = 'test-secret';
    resetPhotoUrlSecret();
});

describe('parseProfilePatch', () => {
    it('trims, collapses whitespace and turns blanks into null', () => {
        const r = parseProfilePatch({ displayName: '  Will   C. ', title: '   ' }, { canEditCompany: false });
        expect(r).toEqual({ ok: true, patch: { displayName: 'Will C.', title: null } });
    });

    it('caps long values and rejects non-strings', () => {
        const long = 'x'.repeat(500);
        const ok = parseProfilePatch({ displayName: long }, { canEditCompany: false });
        expect(ok.ok && ok.patch.displayName?.length).toBe(120);
        const bad = parseProfilePatch({ title: 42 }, { canEditCompany: false });
        expect(bad).toMatchObject({ ok: false, status: 400 });
    });

    it('refuses an empty patch', () => {
        expect(parseProfilePatch({}, { canEditCompany: true })).toMatchObject({ ok: false, status: 400 });
        expect(parseProfilePatch(null, { canEditCompany: true })).toMatchObject({ ok: false, status: 400 });
    });

    it('only lets directors and admins rename the company, and never to blank', () => {
        expect(canEditCompanyName('admin')).toBe(true);
        expect(canEditCompanyName('director')).toBe(true);
        expect(canEditCompanyName('department_manager')).toBe(false);
        expect(canEditCompanyName('technician')).toBe(false);
        expect(parseProfilePatch({ companyName: 'New' }, { canEditCompany: false })).toMatchObject({ ok: false, status: 403 });
        expect(parseProfilePatch({ companyName: '  ' }, { canEditCompany: true })).toMatchObject({ ok: false, status: 400 });
        expect(parseProfilePatch({ companyName: ' Summit  Gardens ' }, { canEditCompany: true })).toEqual({ ok: true, patch: { companyName: 'Summit Gardens' } });
    });

    it('validates the picture: type, bytes, size, edge; null removes it', () => {
        expect(parseProfilePatch({ avatar: null }, { canEditCompany: false })).toEqual({ ok: true, patch: { avatar: null } });
        expect(parseProfilePatch({ avatar: { mediaType: 'image/gif', data: 'AAAA' } }, { canEditCompany: false })).toMatchObject({ ok: false, status: 400 });
        expect(parseProfilePatch({ avatar: { mediaType: 'image/jpeg', data: '' } }, { canEditCompany: false })).toMatchObject({ ok: false, status: 400 });
        expect(parseProfilePatch({ avatar: { mediaType: 'image/jpeg', data: '***' } }, { canEditCompany: false })).toMatchObject({ ok: false, status: 400 });
        const huge = Buffer.alloc(600_001, 1).toString('base64');
        expect(parseProfilePatch({ avatar: { mediaType: 'image/jpeg', data: huge } }, { canEditCompany: false })).toMatchObject({ ok: false, status: 413 });
        expect(parseProfilePatch({ avatar: { mediaType: 'image/jpeg', data: JPEG.toString('base64'), width: 1600, height: 900 } }, { canEditCompany: false })).toMatchObject({ ok: false, status: 400 });
        const ok = parseProfilePatch({ avatar: { mediaType: 'IMAGE/PNG', data: `data:image/png;base64,${JPEG.toString('base64')}`, width: 512, height: 384 } }, { canEditCompany: false });
        expect(ok.ok && ok.patch.avatar).toEqual({ mediaType: 'image/png', data: JPEG, width: 512, height: 384 });
    });
});

describe('avatar URLs', () => {
    it('round-trips, carries the version, and is distinct from photo signatures', () => {
        const now = 1_700_000_000_000;
        const url = avatarUrl(USER_ID, 1_699_999_000_000, now);
        const q = new URLSearchParams(url.split('?')[1]);
        expect(url.startsWith('/.netlify/functions/user-avatar?')).toBe(true);
        expect(q.get('id')).toBe(USER_ID);
        expect(q.get('ver')).toBe('1699999000000');
        expect(verifyAvatarSignature(USER_ID, 1_699_999_000_000, Number(q.get('exp')), q.get('sig')!, now)).toBe(true);
        expect(verifyAvatarSignature(USER_ID, 1_699_999_000_001, Number(q.get('exp')), q.get('sig')!, now)).toBe(false);
        expect(verifyAvatarSignature(USER_ID, 1_699_999_000_000, Number(q.get('exp')), q.get('sig')!, Number(q.get('exp')) + 1)).toBe(false);
        const exp = now + 1000;
        expect(signAvatar(USER_ID, 1, exp)).not.toBe(signPhoto(USER_ID, 'full', exp));
    });
});

describe('manage-profile GET', () => {
    it('requires a signed-in user', async () => {
        auth.context = null;
        const res = await call(profileHandler, { httpMethod: 'GET' });
        expect(res.statusCode).toBe(401);
    });

    it('returns the profile with a signed avatar URL and the company-rename permission', async () => {
        auth.context = { userId: USER_ID, companyId: 'c1', role: 'director', departments: [] };
        responders = [profileRow({ display_name: 'Will', title: 'Head grower', role: 'director' }), avatarVersion(1_700_000_000_000)];
        const res = await call(profileHandler, { httpMethod: 'GET' });
        expect(res.statusCode).toBe(200);
        const { profile } = JSON.parse(res.body);
        expect(profile).toMatchObject({
            userId: USER_ID, email: 'will@example.com', name: 'Will Cann', displayName: 'Will', title: 'Head grower',
            role: 'director', company: { id: 'c1', name: 'Green Valley' }, canEditCompany: true, editable: true,
        });
        expect(profile.avatarUrl).toMatch(/user-avatar\?id=00000000-0000-4000-8000-00000000000a&ver=1700000000000&exp=\d+&sig=/);
        const q = calls.find(c => /u\.display_name/.test(c.text))!;
        expect(q.values).toEqual([USER_ID, 'c1']);
    });

    it('has no avatar URL when no picture is stored and technicians cannot rename the company', async () => {
        responders = [profileRow(), avatarVersion(null)];
        const { profile } = JSON.parse((await call(profileHandler, { httpMethod: 'GET' })).body);
        expect(profile.avatarUrl).toBeNull();
        expect(profile.displayName).toBeNull();
        expect(profile.canEditCompany).toBe(false);
    });

    it('degrades to a read-only profile before migration 076', async () => {
        responders = [
            { match: /u\.display_name/, throws: { code: '42703' } },
            { match: /SELECT u\.id, u\.email, u\.name, u\.role, c\.id AS company_id/, rows: [{ id: USER_ID, email: 'will@example.com', name: 'Will Cann', role: 'technician', company_id: 'c1', company_name: 'Green Valley' }] },
        ];
        const res = await call(profileHandler, { httpMethod: 'GET' });
        expect(res.statusCode).toBe(200);
        const { profile } = JSON.parse(res.body);
        expect(profile).toMatchObject({ name: 'Will Cann', displayName: null, avatarUrl: null, editable: false, company: { name: 'Green Valley' } });
    });

    it('404s when the user row is missing', async () => {
        const res = await call(profileHandler, { httpMethod: 'GET' });
        expect(res.statusCode).toBe(404);
    });
});

describe('manage-profile PATCH', () => {
    it('stores only personal workflow choices on the authenticated member, never their access role', async () => {
        auth.context = { userId: USER_ID, companyId: 'c1', role: 'technician', departments: ['trim'] };
        const prefs = { focus: 'trim', home: 'dashboard' };
        responders = [profileRow({ has_preferences_column: true, work_preferences: prefs }), avatarVersion(null)];
        const res = await call(profileHandler, {
            httpMethod: 'PATCH', body: JSON.stringify({ workPreferences: { ...prefs, role: 'admin' }, role: 'admin' }),
        });
        expect(JSON.parse(res.body).profile).toMatchObject({ workPreferences: prefs, role: 'technician', departments: ['trim'] });
        const writes = calls.filter(c => c.text.startsWith('UPDATE'));
        expect(writes).toHaveLength(1);
        expect(writes[0].text).toContain('WHERE id = ?::uuid AND company_id = ?');
        expect(writes[0].values).toEqual([JSON.stringify(prefs), USER_ID, 'c1']);
    });

    it('rejects invalid and unavailable destinations before writing', async () => {
        for (const [workPreferences, expected] of [
            [null, 400], [{ focus: 'constructor', home: 'ai' }, 400],
            [{ focus: 'trim', home: 'settings' }, 400], [{ focus: 'crew', home: 'ordering' }, 400],
            [{ focus: 'operations', home: 'reports' }, 403],
        ]) {
            const res = await call(profileHandler, { httpMethod: 'PATCH', body: JSON.stringify({ workPreferences }) });
            expect(res.statusCode).toBe(expected);
        }
        expect(calls).toHaveLength(0);
    });

    it('distinguishes a new member from a skipped setup and from a pre-077 database', async () => {
        for (const prefs of [undefined, null, 'skipped']) {
            responders = [profileRow({ has_preferences_column: prefs !== undefined, work_preferences: prefs })];
            const res = await call(profileHandler, { httpMethod: 'GET' });
            expect(JSON.parse(res.body).profile.workPreferences).toBe(prefs);
        }
    });

    it('refuses a company rename from a technician without touching the database', async () => {
        const res = await call(profileHandler, { httpMethod: 'PATCH', body: JSON.stringify({ companyName: 'Mine Now' }) });
        expect(res.statusCode).toBe(403);
        expect(calls.length).toBe(0);
    });

    it('rejects invalid JSON and empty patches', async () => {
        expect((await call(profileHandler, { httpMethod: 'PATCH', body: '{nope' })).statusCode).toBe(400);
        expect((await call(profileHandler, { httpMethod: 'PATCH', body: '{}' })).statusCode).toBe(400);
        expect(calls.length).toBe(0);
    });

    it('lets a director rename the company and saves name + title, mirroring the display name to the roster', async () => {
        auth.context = { userId: USER_ID, companyId: 'c1', role: 'director', departments: [] };
        responders = [profileRow({ display_name: 'Will', title: 'Head grower', company_name: 'Summit Gardens', role: 'director' }), avatarVersion(null)];
        const res = await call(profileHandler, { httpMethod: 'PATCH', body: JSON.stringify({ displayName: ' Will ', title: 'Head grower', companyName: 'Summit Gardens' }) });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).profile).toMatchObject({ displayName: 'Will', title: 'Head grower', company: { name: 'Summit Gardens' } });

        const users = calls.find(c => /UPDATE users SET display_name/.test(c.text))!;
        expect(users.values).toEqual([true, 'Will', true, 'Head grower', USER_ID, 'c1']);
        const roster = calls.find(c => /UPDATE trimmer_profiles tp SET name = COALESCE/.test(c.text))!;
        expect(roster.values).toEqual(['Will', USER_ID, 'c1']);
        const company = calls.find(c => /UPDATE companies SET name/.test(c.text))!;
        expect(company.values).toEqual(['Summit Gardens', 'c1']);
        expect(calls.some(c => /user_avatars/.test(c.text) && /INSERT|DELETE/.test(c.text))).toBe(false);
    });

    it('clears a display name with null and leaves the title untouched', async () => {
        responders = [profileRow(), avatarVersion(null)];
        const res = await call(profileHandler, { httpMethod: 'PATCH', body: JSON.stringify({ displayName: null }) });
        expect(res.statusCode).toBe(200);
        const users = calls.find(c => /UPDATE users SET display_name/.test(c.text))!;
        expect(users.values).toEqual([true, null, false, null, USER_ID, 'c1']);
        const roster = calls.find(c => /UPDATE trimmer_profiles tp SET name = COALESCE/.test(c.text))!;
        expect(roster.values[0]).toBeNull();
        expect(roster.text).toMatch(/COALESCE\(\?, u\.name, tp\.name\)/);
    });

    it('stores a picture (upsert) and returns its signed URL', async () => {
        responders = [
            { match: /INSERT INTO user_avatars/, rows: [{ version: '1700000000000' }] },
            profileRow(),
            avatarVersion(1_700_000_000_000),
        ];
        const res = await call(profileHandler, {
            httpMethod: 'PATCH',
            body: JSON.stringify({ avatar: { mediaType: 'image/jpeg', data: JPEG.toString('base64'), width: 512, height: 512 } }),
        });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).profile.avatarUrl).toMatch(/user-avatar\?id=.*&ver=1700000000000/);
        const insert = calls.find(c => /INSERT INTO user_avatars/.test(c.text))!;
        expect(insert.text).toMatch(/ON CONFLICT \(user_id\) DO UPDATE/);
        expect(insert.values).toEqual([USER_ID, 'c1', 'image/jpeg', 512, 512, JPEG.length, JPEG.toString('hex')]);
        expect(calls.some(c => /UPDATE users SET display_name/.test(c.text))).toBe(false);
    });

    it('removes the picture with avatar: null', async () => {
        responders = [
            { match: /DELETE FROM user_avatars/, rows: [{ user_id: USER_ID }] },
            profileRow(),
            avatarVersion(null),
        ];
        const res = await call(profileHandler, { httpMethod: 'PATCH', body: JSON.stringify({ avatar: null }) });
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).profile.avatarUrl).toBeNull();
        const del = calls.find(c => /DELETE FROM user_avatars/.test(c.text))!;
        expect(del.values).toEqual([USER_ID, 'c1']);
    });

    it('answers 503 when the profile columns are missing', async () => {
        responders = [{ match: /UPDATE users SET display_name/, throws: { code: '42703' } }];
        const res = await call(profileHandler, { httpMethod: 'PATCH', body: JSON.stringify({ displayName: 'Will' }) });
        expect(res.statusCode).toBe(503);
        expect(JSON.parse(res.body).error).toMatch(/076/);
    });
});

describe('user-avatar GET', () => {
    it('refuses missing, expired and forged links without touching the database', async () => {
        const exp = Date.now() + 1000;
        let res = await call(avatarHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: USER_ID, ver: '1', exp: String(exp) } });
        expect(res.statusCode).toBe(400);
        res = await call(avatarHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: USER_ID, ver: '1', exp: String(exp - 2000), sig: signAvatar(USER_ID, 1, exp - 2000) } });
        expect(res.statusCode).toBe(403);
        res = await call(avatarHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: { id: USER_ID, ver: '2', exp: String(exp), sig: signAvatar(USER_ID, 1, exp) } });
        expect(res.statusCode).toBe(403);
        expect(res.headers?.['Cache-Control']).toBe('no-store');
        expect(calls.length).toBe(0);
    });

    it('serves the bytes of a signed link', async () => {
        responders = [{ match: /SELECT media_type, encode\(data, 'base64'\) AS b64 FROM user_avatars/, rows: [{ media_type: 'image/png', b64: JPEG.toString('base64') }] }];
        const q = Object.fromEntries(new URLSearchParams(avatarUrl(USER_ID, 1_700_000_000_000).split('?')[1]));
        const res = await call(avatarHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q });
        expect(res.statusCode).toBe(200);
        expect(res.isBase64Encoded).toBe(true);
        expect(res.headers?.['Content-Type']).toBe('image/png');
        expect(Buffer.from(res.body, 'base64')).toEqual(JPEG);
    });

    it('404s when the user has no picture', async () => {
        const q = Object.fromEntries(new URLSearchParams(avatarUrl(USER_ID, 1).split('?')[1]));
        const res = await call(avatarHandler, { httpMethod: 'GET', headers: {}, queryStringParameters: q });
        expect(res.statusCode).toBe(404);
    });
});
