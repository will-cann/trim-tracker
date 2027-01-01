import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PhotoVariant } from './photoStore';

/**
 * Signed, expiring URLs for plant health photos. An <img src> can't carry
 * the Bearer token, so the API hands out URLs that prove the server issued
 * them. PHOTO_URL_SECRET signs them; without it the secret derives from the
 * database connection string, which is already deploy-specific and private.
 */

export const PHOTO_URL_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const PHOTO_FUNCTION_PATH = '/.netlify/functions/plant-health-photo';

let cachedSecret: string | null = null;

function signingSecret(): string {
    if (cachedSecret) return cachedSecret;
    const explicit = process.env.PHOTO_URL_SECRET?.trim();
    if (explicit) return (cachedSecret = explicit);
    const dbUrl = process.env.NETLIFY_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!dbUrl) throw new Error('PHOTO_URL_SECRET is not set and no database URL is available to derive it from');
    return (cachedSecret = createHash('sha256').update(`photo-url:${dbUrl}`).digest('hex'));
}

/** Test hook: forget the cached secret so env changes take effect. */
export function resetPhotoUrlSecret(): void {
    cachedSecret = null;
}

export function signPhoto(photoId: string, variant: PhotoVariant, expiresAt: number): string {
    return createHmac('sha256', signingSecret())
        .update(`${photoId}:${variant}:${expiresAt}`)
        .digest('base64url');
}

export function verifyPhotoSignature(photoId: string, variant: PhotoVariant, expiresAt: number, signature: string, now = Date.now()): boolean {
    if (!Number.isFinite(expiresAt) || expiresAt < now) return false;
    const expected = Buffer.from(signPhoto(photoId, variant, expiresAt));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

export function photoUrl(photoId: string, variant: PhotoVariant, now = Date.now()): string {
    const exp = now + PHOTO_URL_TTL_MS;
    const q = new URLSearchParams({ id: photoId, v: variant, exp: String(exp), sig: signPhoto(photoId, variant, exp) });
    return `${PHOTO_FUNCTION_PATH}?${q.toString()}`;
}

// ── Profile pictures ────────────────────────────────────────────────────────
// Same secret and shape, served by user-avatar.ts. `version` is the avatar
// row's updated_at (ms), so a replaced picture gets a new URL and the old one
// can stay cached.

export const AVATAR_FUNCTION_PATH = '/.netlify/functions/user-avatar';

export function signAvatar(userId: string, version: number, expiresAt: number): string {
    return createHmac('sha256', signingSecret())
        .update(`avatar:${userId}:${version}:${expiresAt}`)
        .digest('base64url');
}

export function verifyAvatarSignature(userId: string, version: number, expiresAt: number, signature: string, now = Date.now()): boolean {
    if (!Number.isFinite(expiresAt) || expiresAt < now || !Number.isFinite(version)) return false;
    const expected = Buffer.from(signAvatar(userId, version, expiresAt));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

export function avatarUrl(userId: string, version: number, now = Date.now()): string {
    const exp = now + PHOTO_URL_TTL_MS;
    const q = new URLSearchParams({ id: userId, ver: String(version), exp: String(exp), sig: signAvatar(userId, version, exp) });
    return `${AVATAR_FUNCTION_PATH}?${q.toString()}`;
}

// ── Extraction run photos ───────────────────────────────────────────────────
// Same secret and shape, served by extraction-run-photo.ts. Scoped with its
// own prefix so a plant-photo signature can't be replayed against a run photo.

export const RUN_PHOTO_FUNCTION_PATH = '/.netlify/functions/extraction-run-photo';

export function signRunPhoto(photoId: string, variant: PhotoVariant, expiresAt: number): string {
    return createHmac('sha256', signingSecret())
        .update(`run-photo:${photoId}:${variant}:${expiresAt}`)
        .digest('base64url');
}

export function verifyRunPhotoSignature(photoId: string, variant: PhotoVariant, expiresAt: number, signature: string, now = Date.now()): boolean {
    if (!Number.isFinite(expiresAt) || expiresAt < now) return false;
    const expected = Buffer.from(signRunPhoto(photoId, variant, expiresAt));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

export function runPhotoUrl(photoId: string, variant: PhotoVariant, now = Date.now()): string {
    const exp = now + PHOTO_URL_TTL_MS;
    const q = new URLSearchParams({ id: photoId, v: variant, exp: String(exp), sig: signRunPhoto(photoId, variant, exp) });
    return `${RUN_PHOTO_FUNCTION_PATH}?${q.toString()}`;
}

// ── Bug report screenshots ──────────────────────────────────────────────────
// Same secret, served by bug-report-screenshot.ts. A screenshot is written
// once with its report, so the report id alone identifies it.

export const BUG_SCREENSHOT_FUNCTION_PATH = '/.netlify/functions/bug-report-screenshot';

export function signBugScreenshot(reportId: string, expiresAt: number): string {
    return createHmac('sha256', signingSecret())
        .update(`bug-screenshot:${reportId}:${expiresAt}`)
        .digest('base64url');
}

export function verifyBugScreenshotSignature(reportId: string, expiresAt: number, signature: string, now = Date.now()): boolean {
    if (!Number.isFinite(expiresAt) || expiresAt < now) return false;
    const expected = Buffer.from(signBugScreenshot(reportId, expiresAt));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
}

export function bugScreenshotUrl(reportId: string, now = Date.now()): string {
    const exp = now + PHOTO_URL_TTL_MS;
    const q = new URLSearchParams({ id: reportId, exp: String(exp), sig: signBugScreenshot(reportId, exp) });
    return `${BUG_SCREENSHOT_FUNCTION_PATH}?${q.toString()}`;
}
