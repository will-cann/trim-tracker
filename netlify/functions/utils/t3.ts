import { AsyncLocalStorage } from 'node:async_hooks';
import type { T3Mode } from '../../../shared/manifest/t3';

/**
 * Thin client for the T3 API (Track & Trace Tools, https://api.trackandtrace.tools),
 * which wraps metrc.com with a REST interface. Authenticates with a long-lived
 * secret key generated at https://api.trackandtrace.tools/v2/pages/secret-key
 * against the Metrc login that owns the facility licences.
 *
 * Where the key comes from: a handler that has resolved a company's
 * credentials (utils/metrcConnections.ts — the company's own stored key, or the
 * deploy's T3_API_KEY for the allowlisted company) wraps its T3 calls in
 * `withT3(creds, …)`. Everything in this module then reads those credentials;
 * outside such a scope the env vars are used, so single-tenant deploys and
 * scripts keep working unchanged.
 *
 * T3 has no scoped keys: a secret key carries every permission of the Metrc
 * login behind it. The mode is how NeuroCann limits what that key is used for:
 *   read-only (default) — reads + dry-run validation only; submit is refused here
 *   sandbox             — the key is swapped for a Metrc sandbox JWT on each call
 *   live                — real writes when a caller passes submit=true
 *
 * Every data endpoint is scoped by `licenseNumber`. Mutations are dry runs unless
 * `submit=true` is passed, so callers decide explicitly when Metrc is written to.
 */

const T3_BASE_URL = process.env.T3_API_URL || 'https://api.trackandtrace.tools';
const PAGE_SIZE = 500;
/** Metrc labels are 24 chars; ~40 OR'd label filters keeps URLs well under 8 KB. */
const LABEL_FILTER_CHUNK = 40;
/** One retry on a 5xx / dropped GET; T3 has to load Metrc pages and sometimes just needs a second. */
const RETRY_DELAY_MS = 1500;

export type QueryValue = string | number | boolean | undefined | null | Array<string | number>;
export type Query = Record<string, QueryValue>;

export class T3Error extends Error {
    constructor(
        message: string,
        public readonly status: number,
        public readonly code?: string,
        public readonly detail?: string,
    ) {
        super(message);
        this.name = 'T3Error';
    }
}

// ── Credentials ────────────────────────────────────────────────────────────

export interface T3Credentials {
    apiKey: string;
    mode: T3Mode;
}

const credentialScope = new AsyncLocalStorage<T3Credentials>();

export function parseT3Mode(raw: string | undefined | null): T3Mode {
    const v = (raw || 'read-only').trim().toLowerCase();
    if (v === 'live' || v === 'sandbox') return v;
    return 'read-only';
}

/** The deploy-wide key, when the site has one (per-customer deploys, local dev). */
export function envT3Credentials(): T3Credentials | null {
    const apiKey = process.env.T3_API_KEY;
    return apiKey ? { apiKey, mode: parseT3Mode(process.env.T3_MODE) } : null;
}

/** Run `fn` with every T3 call inside it authenticated as `creds`. */
export function withT3<T>(creds: T3Credentials, fn: () => Promise<T>): Promise<T> {
    return credentialScope.run(creds, fn);
}

function currentCredentials(): T3Credentials | null {
    return credentialScope.getStore() ?? envT3Credentials();
}

export function isT3Configured(): boolean {
    return currentCredentials() !== null;
}

export function t3Mode(): T3Mode {
    return currentCredentials()?.mode ?? 'read-only';
}

export const t3WritesAllowed = () => t3Mode() !== 'read-only';

function buildUrl(path: string, query?: Query): string {
    const url = new URL(path, T3_BASE_URL);
    for (const [key, value] of Object.entries(query ?? {})) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
            for (const v of value) url.searchParams.append(key, String(v));
        } else {
            url.searchParams.set(key, String(value));
        }
    }
    return url.toString();
}

/** T3 errors are RFC 7807-ish: { code, title, detail, status }. */
function describeError(status: number, body: unknown): T3Error {
    const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const code = typeof o.code === 'string' ? o.code : undefined;
    const detail = typeof o.detail === 'string' ? o.detail : typeof o.message === 'string' ? o.message : undefined;
    const title = typeof o.title === 'string' ? o.title : undefined;

    let message: string;
    if (status === 401) message = detail ?? 'T3 rejected the secret key. Regenerate it at api.trackandtrace.tools/v2/pages/secret-key and connect it again in Settings → Metrc.';
    else if (status === 402 || /t3\+|subscription/i.test(`${code} ${title} ${detail}`)) message = detail ?? 'This T3 account needs an active T3+ subscription for Metrc data and transfer endpoints.';
    else if (status === 403) message = detail ?? 'The Metrc login behind the T3 key does not have access to that licence or action.';
    else if (status === 409 && code === 'SECRET_KEY_LIMIT_EXCEEDED') message = detail ?? 'This T3 account already has the maximum number of secret keys. Revoke an unused key at dash.trackandtrace.tools and try again.';
    else if (status === 423) message = detail ?? 'Metrc temporarily locked this login after repeated failed sign-ins. Wait a few minutes or sign in at metrc.com first, then try again.';
    else if (status === 400) message = detail ?? title ?? 'T3 rejected the request.';
    else if (status >= 500) message = 'T3 or Metrc is having trouble right now. Try again in a moment.';
    else message = detail ?? title ?? `T3 request failed (${status}).`;
    return new T3Error(message, status, code, detail);
}

async function parseBody(res: Response): Promise<unknown> {
    const text = await res.text();
    if (!text) return null;
    try {
        return JSON.parse(text);
    } catch {
        return { detail: text.slice(0, 300) };
    }
}

async function rawFetch(url: string, init: RequestInit): Promise<Response> {
    try {
        return await fetch(url, init);
    } catch (err) {
        throw new T3Error(`Could not reach T3: ${err instanceof Error ? err.message : String(err)}`, 502, 'UNREACHABLE');
    }
}

// ── Sandbox session ────────────────────────────────────────────────────────

/** One cached sandbox JWT per secret key, since several companies may share a lambda. */
const sandboxJwts = new Map<string, { token: string; mintedAt: number }>();
const SANDBOX_JWT_TTL_MS = 20 * 60 * 1000;

/**
 * POST /v2/auth/sandbox swaps the secret key's Metrc session for a JWT on the
 * matching sandbox host. Metrc must have provisioned a sandbox for that login;
 * otherwise T3 answers 400 and we surface that plainly.
 */
async function sandboxToken(apiKey: string, force = false): Promise<string> {
    const cached = sandboxJwts.get(apiKey);
    if (!force && cached && Date.now() - cached.mintedAt < SANDBOX_JWT_TTL_MS) return cached.token;
    const res = await rawFetch(buildUrl('/v2/auth/sandbox'), {
        method: 'POST',
        headers: { Accept: 'application/json', 'X-T3-API-Key': apiKey },
    });
    const body = await parseBody(res);
    if (res.status === 400) {
        throw new T3Error(
            'Sandbox mode is on, but Metrc has not provisioned a sandbox for this login. Ask Metrc support for sandbox access on the state hostname, or switch the connection to read-only.',
            400,
            'SANDBOX_UNAVAILABLE',
        );
    }
    if (!res.ok) throw describeError(res.status, body);
    const token = (body as { accessToken?: string } | null)?.accessToken;
    if (!token) throw new T3Error('T3 sandbox exchange returned no token.', 502, 'SANDBOX_NO_TOKEN');
    sandboxJwts.set(apiKey, { token, mintedAt: Date.now() });
    return token;
}

/** Exposed for tests. */
export function resetSandboxSession() {
    sandboxJwts.clear();
}

// ── Core request ───────────────────────────────────────────────────────────

export async function t3Request<T>(
    path: string,
    opts: { method?: 'GET' | 'POST'; query?: Query; body?: unknown } = {},
): Promise<T> {
    const creds = currentCredentials();
    if (!creds) throw new T3Error('No Metrc connection for this company. Connect one in Settings → Metrc.', 503, 'NOT_CONFIGURED');
    const { apiKey, mode } = creds;

    const url = buildUrl(path, opts.query);
    const send = async (auth: Record<string, string>) => {
        const headers: Record<string, string> = { Accept: 'application/json', ...auth };
        if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
        return rawFetch(url, {
            method: opts.method ?? 'GET',
            headers,
            body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        });
    };

    const attempt = async (): Promise<Response> => {
        if (mode === 'sandbox') {
            let res = await send({ Authorization: `Bearer ${await sandboxToken(apiKey)}` });
            if (res.status === 401) res = await send({ Authorization: `Bearer ${await sandboxToken(apiKey, true)}` });
            return res;
        }
        return send({ 'X-T3-API-Key': apiKey });
    };

    // T3 loads real Metrc pages; a 5xx or a dropped connection is usually a blip, so a GET gets one more try.
    const isGet = (opts.method ?? 'GET') === 'GET';
    let res: Response;
    try {
        res = await attempt();
        if (res.status >= 500 && isGet) {
            await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
            res = await attempt();
        }
    } catch (err) {
        if (!isGet || !(err instanceof T3Error && err.code === 'UNREACHABLE')) throw err;
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
        res = await attempt();
    }

    const json = await parseBody(res);
    if (!res.ok) throw describeError(res.status, json);
    return json as T;
}

// ── Minting a secret key from a Metrc login ────────────────────────────────

/**
 * What T3 needs to log in to Metrc as someone: the same fields the dash asks
 * for. Colorado adds an email, Michigan a TOTP seed. None of it is stored or
 * logged here; T3 keeps it encrypted behind the key it hands back.
 */
export interface MetrcLoginInput {
    username: string;
    password: string;
    hostname: string;
    email?: string;
    otpSeed?: string;
}

const loginBody = (login: MetrcLoginInput) => ({
    username: login.username,
    password: login.password,
    hostname: login.hostname,
    ...(login.email ? { email: login.email } : {}),
    ...(login.otpSeed ? { otpSeed: login.otpSeed } : {}),
});

/** These `/v2/auth/*` endpoints take no key; they are how a key comes to exist. */
async function unauthenticatedPost(path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const res = await rawFetch(buildUrl(path), {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: res.status, body: await parseBody(res) };
}

const metrcLoginRejected = (hostname: string) =>
    new T3Error(`Metrc did not accept that username and password for ${hostname}. Check them by signing in at https://${hostname} and try again.`, 401, 'METRC_LOGIN_REJECTED');

/**
 * POST /v2/auth/credentials — a free endpoint that just logs the person into
 * Metrc and returns a short-lived JWT we discard. Used as a pre-flight so a
 * typo in the password is reported as exactly that, with one failed Metrc
 * login rather than several. Not usable for Michigan (wants a live OTP, not the seed).
 */
export async function t3CheckMetrcLogin(login: MetrcLoginInput): Promise<void> {
    const { status, body } = await unauthenticatedPost('/v2/auth/credentials', loginBody({ ...login, otpSeed: undefined }));
    if (status === 401 || status === 403) throw metrcLoginRejected(login.hostname);
    if (status >= 400) throw describeError(status, body);
}

export interface T3MintedKey {
    secretKey: string;
    /** True when T3 also registered the login under our organisation (a T3+ seat). */
    registered: boolean;
}

/**
 * POST /v2/auth/register — registers the Metrc login under the T3 organisation
 * that owns `registrationSecret` (consuming one T3+ seat) and mints a secret
 * key in the same call. 409 means the login is already in that organisation.
 */
export async function t3RegisterMetrcLogin(login: MetrcLoginInput, registrationSecret: string): Promise<T3MintedKey> {
    const { status, body } = await unauthenticatedPost('/v2/auth/register', { ...loginBody(login), registrationSecret });
    const o = (body && typeof body === 'object' ? body : {}) as { secretKey?: string; detail?: string };
    if (status === 409) throw new T3Error('Already registered under this organisation.', 409, 'ALREADY_REGISTERED');
    if (status === 402) throw new T3Error('The T3+ organisation has no free seats (or no active subscription), so this Metrc login cannot be added right now.', 402, 'T3_SEATS');
    if (status === 401) {
        // T3 answers 401 for both a bad Metrc login and a bad registration secret.
        throw new T3Error(o.detail ?? 'T3 rejected the registration: Metrc login failed or the registration secret is wrong.', 401, 'REGISTER_REJECTED');
    }
    if (status >= 400) throw describeError(status, body);
    if (!o.secretKey) throw new T3Error('T3 registered the login but returned no secret key.', 502, 'NO_SECRET_KEY');
    return { secretKey: o.secretKey, registered: true };
}

/** POST /v2/auth/secretkey — mints a key for a login T3 already knows (or any login, without a T3+ seat). */
export async function t3MintSecretKey(login: MetrcLoginInput): Promise<T3MintedKey> {
    const { status, body } = await unauthenticatedPost('/v2/auth/secretkey', loginBody(login));
    const o = (body && typeof body === 'object' ? body : {}) as { secretKey?: string };
    if (status === 401 || status === 403) throw metrcLoginRejected(login.hostname);
    if (status >= 400) throw describeError(status, body);
    if (!o.secretKey) throw new T3Error('T3 returned no secret key.', 502, 'NO_SECRET_KEY');
    return { secretKey: o.secretKey, registered: false };
}

// ── Account ────────────────────────────────────────────────────────────────

export interface T3WhoAmI {
    authMode?: string;
    username?: string;
    hostname?: string;
    hasT3plus?: boolean;
    t3plusSubscriptionTier?: string | null;
    subscriptionStatus?: string | null;
    /** 'reports' on the basic tier (only `/report` endpoints), 'full' on Team/Enterprise. */
    t3plusApiAccessLevel?: string | null;
}

export const t3WhoAmI = () => t3Request<T3WhoAmI>('/v2/auth/whoami');

export const t3Licenses = () => t3Request<Array<{ licenseNumber: string; licenseName: string }>>('/v2/licenses');

/** Metrc permissions on the packages page for one licence, e.g. "packages/active:new_transfer". */
export const t3PackagePermissions = (licenseNumber: string) =>
    t3Request<string[]>('/v2/permissions', { query: { licenseNumber, view: 'packages' } });

export const grantsAction = (permissions: string[], action: string) => permissions.some(p => p.split(':')[1] === action);

/**
 * Metrc permissions on the plants view for one licence, e.g. "plants/vegetative".
 * A manufacturing licence has none, which is how the sync knows to skip its
 * cultivation lists instead of getting 401s from pages Metrc won't show.
 */
export const t3PlantPermissions = (licenseNumber: string) =>
    t3Request<string[]>('/v2/permissions', { query: { licenseNumber, view: 'plants' } });

// ── Collections ────────────────────────────────────────────────────────────

interface Page<T> {
    page?: number;
    totalPages?: number;
    pageSize?: number;
    total?: number;
    data?: T[];
}

/** Reads every page of a T3 collection endpoint. */
export async function t3Collection<T>(path: string, query: Query = {}, maxPages = 20): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
        const res = await t3Request<Page<T>>(path, { query: { ...query, page, pageSize: PAGE_SIZE } });
        out.push(...(res.data ?? []));
        const totalPages = res.totalPages ?? (res.total !== undefined ? Math.ceil(res.total / (res.pageSize || PAGE_SIZE)) : 1);
        if (page >= totalPages || (res.data ?? []).length === 0) break;
    }
    return out;
}

export interface T3Package {
    id: number;
    label: string;
    licenseNumber?: string;
    quantity?: number;
    unitOfMeasureAbbreviation?: string;
    unitOfMeasureName?: string;
    unitOfMeasureQuantityType?: string;
    item?: {
        id?: number;
        name?: string;
        productCategoryName?: string;
        strainName?: string | null;
        unitWeight?: number | null;
        unitWeightUnitOfMeasureAbbreviation?: string | null;
        unitOfMeasureName?: string;
        quantityTypeName?: string;
    } | null;
    sourcePackageLabels?: string | null;
    sourceHarvestNames?: string | null;
    productionBatchNumber?: string | null;
    labTestingStateName?: string;
    isOnHold?: boolean;
    isInTransit?: boolean;
    isFinished?: boolean;
    isTestingSample?: boolean;
    isProductionBatch?: boolean;
    isTradeSample?: boolean;
    isDonation?: boolean;
    packagedDate?: string | null;
    finishedDate?: string | null;
    lastModified?: string | null;
    locationName?: string | null;
    note?: string | null;
}

// ── Sync lists (Metrc → NeuroCann mirror; see utils/metrcSync.ts) ──────────

/** GET /v2/items — the licence's registered product items. */
export interface T3Item {
    id: number;
    name: string;
    productCategoryName?: string;
    productCategoryTypeName?: string;
    quantityTypeName?: string;
    unitOfMeasureName?: string;
    strainName?: string | null;
    unitWeight?: number | null;
    unitWeightUnitOfMeasureAbbreviation?: string | null;
    isUsed?: boolean;
    isArchived?: boolean;
    lastModified?: string | null;
}

/** GET /v2/strains */
export interface T3Strain {
    id: number;
    name: string;
    testingStatus?: string;
    isUsed?: boolean;
    isArchived?: boolean;
}

/** GET /v2/locations/active */
export interface T3Location {
    id: number;
    name: string;
    locationTypeName?: string;
    forPlants?: boolean;
    forPlantBatches?: boolean;
    forHarvests?: boolean;
    forPackages?: boolean;
    isArchived?: boolean;
}

const ITEM_MASK = [
    'id', 'name', 'productCategoryName', 'productCategoryTypeName', 'quantityTypeName', 'unitOfMeasureName',
    'strainName', 'unitWeight', 'unitWeightUnitOfMeasureAbbreviation', 'isUsed', 'isArchived', 'lastModified',
].join(',');
const STRAIN_MASK = 'id,name,testingStatus,isUsed,isArchived';
const LOCATION_MASK = 'id,name,locationTypeName,forPlants,forPlantBatches,forHarvests,forPackages,isArchived';
const SYNC_PACKAGE_MASK = [
    'id', 'label', 'licenseNumber', 'quantity', 'unitOfMeasureAbbreviation', 'unitOfMeasureName', 'unitOfMeasureQuantityType',
    'item.id', 'item.name', 'item.productCategoryName', 'item.strainName', 'item.unitWeight', 'item.unitWeightUnitOfMeasureAbbreviation',
    'item.unitOfMeasureName', 'item.quantityTypeName',
    'sourcePackageLabels', 'sourceHarvestNames', 'productionBatchNumber', 'labTestingStateName',
    'isOnHold', 'isInTransit', 'isFinished', 'isTestingSample', 'isProductionBatch', 'isTradeSample', 'isDonation',
    'packagedDate', 'finishedDate', 'lastModified', 'locationName', 'note',
].join(',');

/** A first full pull across a busy licence can run past 20 pages of 500. */
const SYNC_MAX_PAGES = 60;

/**
 * One package list (`/v2/packages/active|onhold|intransit|inactive`) for a
 * licence, optionally only rows Metrc modified at or after `since`
 * (`lastModified__gte:<ISO8601>`, a datetime filter per the T3 spec).
 */
export const t3PackageList = (path: string, licenseNumber: string, since?: Date) =>
    t3Collection<T3Package>(path, {
        licenseNumber,
        filter: since ? `lastModified__gte:${since.toISOString()}` : undefined,
        collectionMask: SYNC_PACKAGE_MASK,
    }, SYNC_MAX_PAGES);

export const t3Items = (licenseNumber: string, since?: Date) =>
    t3Collection<T3Item>('/v2/items', {
        licenseNumber,
        filter: since ? `lastModified__gte:${since.toISOString()}` : undefined,
        collectionMask: ITEM_MASK,
    }, SYNC_MAX_PAGES);

/** Strains and locations carry no lastModified in T3, so they are always a full pull. */
export const t3Strains = (licenseNumber: string) =>
    t3Collection<T3Strain>('/v2/strains', { licenseNumber, collectionMask: STRAIN_MASK }, SYNC_MAX_PAGES);

export const t3Locations = (licenseNumber: string) =>
    t3Collection<T3Location>('/v2/locations/active', { licenseNumber, collectionMask: LOCATION_MASK }, SYNC_MAX_PAGES);

/** GET /v2/plantbatches/active|inactive — Metrc's immature plants (NeuroCann nursery batches). */
export interface T3PlantBatch {
    id: number;
    name: string;
    plantBatchTypeName?: string | null;
    locationName?: string | null;
    strainName?: string | null;
    untrackedCount?: number;
    trackedCount?: number;
    packagedCount?: number;
    destroyedCount?: number;
    harvestedCount?: number;
    plantedDate?: string | null;
    isOnHold?: boolean;
    lastModified?: string | null;
}

/** GET /v2/harvests/active|inactive */
export interface T3Harvest {
    id: number;
    name: string;
    harvestTypeName?: string | null;
    sourceStrainNames?: string | null;
    dryingLocationName?: string | null;
    currentWeight?: number;
    totalWasteWeight?: number;
    totalWetWeight?: number;
    plantCount?: number;
    unitOfWeightAbbreviation?: string | null;
    isOnHold?: boolean;
    harvestStartDate?: string | null;
    isFinished?: boolean;
    finishedDate?: string | null;
    lastModified?: string | null;
}

/** GET /v2/plants/vegetative|flowering|inactive — tagged plants. */
export interface T3Plant {
    id: number;
    label: string;
    stateName?: string | null;
    growthPhaseName?: string | null;
    plantBatchName?: string | null;
    plantBatchId?: number | null;
    strainName?: string | null;
    locationName?: string | null;
    harvestId?: number | null;
    harvestedDate?: string | null;
    isOnHold?: boolean;
    plantedDate?: string | null;
    vegetativeDate?: string | null;
    floweringDate?: string | null;
    destroyedDate?: string | null;
    lastModified?: string | null;
}

const PLANT_BATCH_MASK = [
    'id', 'name', 'plantBatchTypeName', 'locationName', 'strainName', 'untrackedCount', 'trackedCount',
    'packagedCount', 'destroyedCount', 'harvestedCount', 'plantedDate', 'isOnHold', 'lastModified',
].join(',');
const HARVEST_MASK = [
    'id', 'name', 'harvestTypeName', 'sourceStrainNames', 'dryingLocationName', 'currentWeight', 'totalWasteWeight',
    'totalWetWeight', 'plantCount', 'unitOfWeightAbbreviation', 'isOnHold', 'harvestStartDate', 'isFinished', 'finishedDate', 'lastModified',
].join(',');
const PLANT_MASK = [
    'id', 'label', 'stateName', 'growthPhaseName', 'plantBatchName', 'plantBatchId', 'strainName', 'locationName',
    'harvestId', 'harvestedDate', 'isOnHold', 'plantedDate', 'vegetativeDate', 'floweringDate', 'destroyedDate', 'lastModified',
].join(',');

const sinceFilter = (since?: Date) => (since ? `lastModified__gte:${since.toISOString()}` : undefined);

export const t3PlantBatchList = (path: string, licenseNumber: string, since?: Date) =>
    t3Collection<T3PlantBatch>(path, { licenseNumber, filter: sinceFilter(since), collectionMask: PLANT_BATCH_MASK }, SYNC_MAX_PAGES);

export const t3HarvestList = (path: string, licenseNumber: string, since?: Date) =>
    t3Collection<T3Harvest>(path, { licenseNumber, filter: sinceFilter(since), collectionMask: HARVEST_MASK }, SYNC_MAX_PAGES);

export const t3PlantList = (path: string, licenseNumber: string, since?: Date) =>
    t3Collection<T3Plant>(path, { licenseNumber, filter: sinceFilter(since), collectionMask: PLANT_MASK }, SYNC_MAX_PAGES);

const PACKAGE_MASK = [
    'id', 'label', 'licenseNumber', 'quantity', 'unitOfMeasureAbbreviation',
    'item.name', 'item.productCategoryName', 'item.strainName', 'item.unitWeight', 'item.unitWeightUnitOfMeasureAbbreviation',
    'sourcePackageLabels', 'productionBatchNumber', 'labTestingStateName',
    'isOnHold', 'isInTransit', 'isFinished', 'isTestingSample', 'packagedDate', 'locationName',
].join(',');

/**
 * Looks up packages by tag label on one licence, OR-ing `label__eq` filters in
 * chunks so one scanned order costs a handful of requests rather than one per tag.
 */
export async function t3PackagesByLabel(path: string, licenseNumber: string, labels: string[]): Promise<Map<string, T3Package>> {
    const found = new Map<string, T3Package>();
    const unique = Array.from(new Set(labels.map(l => l.toUpperCase())));
    for (let i = 0; i < unique.length; i += LABEL_FILTER_CHUNK) {
        const chunk = unique.slice(i, i + LABEL_FILTER_CHUNK);
        const rows = await t3Collection<T3Package>(path, {
            licenseNumber,
            filter: chunk.map(l => `label__eq:${l}`),
            filterLogic: chunk.length > 1 ? 'or' : undefined,
            collectionMask: PACKAGE_MASK,
        });
        for (const r of rows) if (r.label) found.set(r.label.toUpperCase(), r);
    }
    return found;
}

/** Packages Metrc will accept on a new transfer from this licence. */
export const t3EligibleTransferPackages = (licenseNumber: string, labels: string[]) =>
    t3PackagesByLabel('/v2/transfers/create/packages', licenseNumber, labels);

/** Everything active on the licence, eligible or not. */
export const t3ActivePackages = (licenseNumber: string, labels: string[]) =>
    t3PackagesByLabel('/v2/packages/active', licenseNumber, labels);

// ── Transfer creation ──────────────────────────────────────────────────────

export interface T3TransferType {
    id: number;
    name: string;
    forLicensedShipments?: boolean;
    forExternalOutgoingShipments?: boolean;
    transactionType?: string;
    transactionTypeName?: string;
    requiresDestinationGrossWeight?: boolean;
    requiresPackagesGrossWeight?: boolean;
    requiresVehicleRegistrationNumber?: boolean;
    requiresInvoiceNumber?: boolean;
    minimumWholesalePrice?: number | null;
    maximumWholesalePrice?: number | null;
}

export interface T3UnitOfMeasure {
    id: number;
    name: string;
    abbreviation?: string;
    quantityType?: string;
    isArchived?: boolean;
}

export interface T3TransferInputs {
    defaultPhoneNumberForQuestions?: string;
    transferTypes?: T3TransferType[];
    unitsOfMeasure?: T3UnitOfMeasure[];
    drivers?: Array<{ id: number; name?: string; employeeId?: string; driversLicenseNumber?: string }>;
    vehicles?: Array<{ id: number; make?: string; model?: string; licensePlateNumber?: string }>;
}

export const t3TransferInputs = (licenseNumber: string) =>
    t3Request<T3TransferInputs>('/v2/transfers/create/inputs', { query: { licenseNumber } });

export interface T3Facility {
    id: number;
    licenseNumber: string;
    facilityName: string;
    facilityTypeName?: string;
}

async function facilityByLicense(path: string, licenseNumber: string, target: string): Promise<T3Facility | null> {
    const rows = await t3Collection<T3Facility>(path, {
        licenseNumber,
        filter: `licenseNumber__eq:${target}`,
        collectionMask: 'id,licenseNumber,facilityName,facilityTypeName',
    }, 1);
    return rows.find(r => r.licenseNumber?.toUpperCase() === target.toUpperCase()) ?? rows[0] ?? null;
}

export const t3Destination = (licenseNumber: string, recipientLicense: string) =>
    facilityByLicense('/v2/transfers/create/destinations', licenseNumber, recipientLicense);

export const t3Transporter = (licenseNumber: string, transporterLicense: string) =>
    facilityByLicense('/v2/transfers/create/transporters', licenseNumber, transporterLicense);

export interface T3CreateTransferResult {
    message?: string;
}

/**
 * Dry runs ask T3 for dynamic validation too (it loads the real Metrc form and
 * checks ids exist) so a read-only deploy still gets a meaningful answer.
 */
export const t3CreateTransfer = (licenseNumber: string, payload: unknown, submit: boolean) =>
    t3Request<T3CreateTransferResult>('/v2/transfers/create', {
        method: 'POST',
        query: { licenseNumber, submit: submit ? 'true' : undefined, applyDynamicValidation: 'true' },
        body: [payload],
    });

export interface T3OutgoingTransfer {
    id: number;
    manifestNumber?: string;
    recipientFacilityLicenseNumber?: string;
    createdDateTime?: string;
    packageCount?: number;
}

/** Newest outgoing transfers first; enough to spot one just created. */
export const t3RecentOutgoing = (licenseNumber: string) =>
    t3Collection<T3OutgoingTransfer>('/v2/transfers/outgoing/active', {
        licenseNumber,
        sort: 'createdDateTime:desc',
        collectionMask: 'id,manifestNumber,recipientFacilityLicenseNumber,createdDateTime,packageCount',
    }, 1);
