import type { Role } from './auth';
import { AVATAR_MEDIA_TYPES, MAX_AVATAR_BYTES, MAX_AVATAR_EDGE } from './avatarStore';
import { isWorkspace, type WorkPreferences } from '../../../shared/workspace';
import { parseHomeWidgetLayout, type HomeWidgetsPatch } from '../../../shared/homeWidgets';

/**
 * Pure rules for Settings → Profile (manage-profile.ts): who may rename the
 * company, and what a PATCH body may change. Kept free of I/O so it tests
 * without a database.
 */

export const DISPLAY_NAME_MAX = 120;
export const TITLE_MAX = 120;
export const COMPANY_NAME_MAX = 255;

/** Renaming the company is a director/admin action (see ROLE_LEVEL in auth.ts). */
export const canEditCompanyName = (role: Role): boolean => role === 'admin' || role === 'director';

export interface AvatarPatch {
    mediaType: string;
    data: Buffer;
    width: number | null;
    height: number | null;
}

export interface ProfilePatch {
    /** `null` clears the field; absent leaves it alone. */
    displayName?: string | null;
    title?: string | null;
    companyName?: string;
    workPreferences?: WorkPreferences;
    /** Home widget layout; `null` returns the person to their focus default. */
    homeWidgets?: HomeWidgetsPatch;
    /** New picture, `null` to remove, absent to leave alone. */
    avatar?: AvatarPatch | null;
}

export type ParsedProfilePatch =
    | { ok: true; patch: ProfilePatch }
    | { ok: false; status: 400 | 403 | 413; error: string };

/** A short free-text field: trimmed, whitespace collapsed, capped; empty → null. */
function cleanText(value: unknown, max: number): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== 'string') return undefined;
    const trimmed = value.replace(/\s+/g, ' ').trim();
    return trimmed ? trimmed.slice(0, max) : null;
}

function decodeBase64(value: unknown): Buffer | null {
    if (typeof value !== 'string') return null;
    const raw = value.startsWith('data:') && value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
    if (!/^[A-Za-z0-9+/=\s]*$/.test(raw)) return null;
    return Buffer.from(raw, 'base64');
}

function positiveInt(v: unknown): number | null {
    const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isInteger(n) && n > 0 && n < 20_000 ? n : null;
}

/**
 * Validate a PATCH body. `companyName` is refused (403) unless the caller may
 * rename the company; an explicit `avatar: null` removes the picture.
 */
export function parseProfilePatch(body: unknown, opts: { canEditCompany: boolean }): ParsedProfilePatch {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const patch: ProfilePatch = {};

    if ('workPreferences' in b) {
        const prefs = b.workPreferences;
        if (prefs === 'skipped') patch.workPreferences = prefs;
        else if (isWorkspace(prefs)) patch.workPreferences = { focus: prefs.focus, home: prefs.home };
        else return { ok: false, status: 400, error: 'Choose a valid work focus and shortcut.' };
    }
    if ('homeWidgets' in b) {
        if (b.homeWidgets === null) patch.homeWidgets = null;
        else {
            const layout = parseHomeWidgetLayout(b.homeWidgets);
            if (!layout) return { ok: false, status: 400, error: 'homeWidgets must be a list of { id, size }.' };
            if (layout.length > 24) return { ok: false, status: 400, error: 'That is more widgets than a home can hold (24).' };
            patch.homeWidgets = layout;
        }
    }
    if ('displayName' in b) {
        const v = cleanText(b.displayName, DISPLAY_NAME_MAX);
        if (v === undefined) return { ok: false, status: 400, error: 'displayName must be a string.' };
        patch.displayName = v;
    }
    if ('title' in b) {
        const v = cleanText(b.title, TITLE_MAX);
        if (v === undefined) return { ok: false, status: 400, error: 'title must be a string.' };
        patch.title = v;
    }
    if ('companyName' in b) {
        if (!opts.canEditCompany) return { ok: false, status: 403, error: 'Only a director or admin can rename the company.' };
        const v = cleanText(b.companyName, COMPANY_NAME_MAX);
        if (!v) return { ok: false, status: 400, error: 'companyName cannot be empty.' };
        patch.companyName = v;
    }
    if ('avatar' in b) {
        if (b.avatar === null) {
            patch.avatar = null;
        } else {
            const a = (b.avatar && typeof b.avatar === 'object' ? b.avatar : {}) as Record<string, unknown>;
            const mediaType = typeof a.mediaType === 'string' ? a.mediaType.toLowerCase() : '';
            if (!AVATAR_MEDIA_TYPES.has(mediaType)) {
                return { ok: false, status: 400, error: `Unsupported image type. Use one of: ${[...AVATAR_MEDIA_TYPES].join(', ')}` };
            }
            const data = decodeBase64(a.data);
            if (!data || data.length === 0) return { ok: false, status: 400, error: 'avatar.data (base64 image bytes) is required.' };
            if (data.length > MAX_AVATAR_BYTES) {
                return { ok: false, status: 413, error: `Picture is too large (${Math.round(data.length / 1024)} KB). Limit is ${Math.round(MAX_AVATAR_BYTES / 1024)} KB after resizing.` };
            }
            const width = positiveInt(a.width);
            const height = positiveInt(a.height);
            if ((width && width > MAX_AVATAR_EDGE) || (height && height > MAX_AVATAR_EDGE)) {
                return { ok: false, status: 400, error: `Picture must be at most ${MAX_AVATAR_EDGE} px on its longest side.` };
            }
            patch.avatar = { mediaType, data, width, height };
        }
    }

    if (Object.keys(patch).length === 0) {
        return { ok: false, status: 400, error: 'Nothing to update. Send displayName, title, companyName, workPreferences, homeWidgets or avatar.' };
    }
    return { ok: true, patch };
}
