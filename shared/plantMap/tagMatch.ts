import { extractTags, isMetrcTag, normalizeTag } from '../metrcTag';

/** Minimum trailing digits accepted for manual tag lookup (e.g. last 4–7 digits). */
export const MIN_TAG_SUFFIX_DIGITS = 4;
/** Maximum trailing digits accepted as a suffix (anything longer must be a full 24-char Metrc tag). */
export const MAX_TAG_SUFFIX_DIGITS = 12;

const SUFFIX_DIGITS_RE = /^[0-9]{4,12}$/;

export type ParsedTagQuery =
    | { kind: 'full'; value: string }
    | { kind: 'suffix'; value: string }
    | { kind: 'empty'; value: '' }
    | { kind: 'invalid'; value: string };

/**
 * Classifies a scanned or typed Metrc plant tag input:
 *  - Full 24-char Metrc tag (normalized; tolerates lowercase, whitespace, hyphens, or surrounding text)
 *  - Trailing digits typed manually (4–12 numeric digits, e.g. last 4–7 digits of a tag)
 *  - Empty or invalid (non-Metrc text, garbled wedge reads, too-short numbers)
 */
export function parseTagQuery(raw: string): ParsedTagQuery {
    const trimmed = raw.trim();
    if (!trimmed) return { kind: 'empty', value: '' };

    const normalized = normalizeTag(trimmed);
    if (!normalized) return { kind: 'invalid', value: '' };

    if (isMetrcTag(normalized)) {
        return { kind: 'full', value: normalized };
    }

    const embedded = extractTags(trimmed);
    if (embedded.length > 0) {
        return { kind: 'full', value: embedded[0] };
    }

    if (SUFFIX_DIGITS_RE.test(normalized)) {
        return { kind: 'suffix', value: normalized };
    }

    return { kind: 'invalid', value: normalized };
}

export interface TaggablePlant {
    id: string;
    label: string;
    tag?: string | null;
}

export type PlantTagMatchResult<T extends TaggablePlant> =
    | { kind: 'match'; plant: T; how: 'exact' | 'suffix'; matchedTag: string }
    | { kind: 'ambiguous'; query: string; matches: T[] }
    | { kind: 'not-found'; query: string; queryKind: 'full' | 'suffix' }
    | { kind: 'invalid'; query: string; reason: 'empty' | 'not-metrc' };

/**
 * Normalized tag strings associated with a plant.
 * Manually tagged plants carry the Metrc tag in `plant.tag`; Metrc-synced plants
 * carry it in `plant.label`. Checking both keeps every facility working seamlessly.
 */
export function plantTagCandidates(plant: TaggablePlant): string[] {
    const out: string[] = [];
    for (const raw of [plant.tag, plant.label]) {
        if (!raw) continue;
        const norm = normalizeTag(raw);
        if (norm && !out.includes(norm)) out.push(norm);
    }
    return out;
}

/**
 * Matches a scanned or typed Metrc tag (or trailing 4–12 digits) against a list of plants.
 * Full 24-char tags match by exact normalized equality; trailing digits match when unique.
 */
export function matchPlantByTag<T extends TaggablePlant>(
    plants: readonly T[],
    raw: string,
): PlantTagMatchResult<T> {
    const parsed = parseTagQuery(raw);
    if (parsed.kind === 'empty') {
        return { kind: 'invalid', query: '', reason: 'empty' };
    }
    if (parsed.kind === 'invalid') {
        return { kind: 'invalid', query: parsed.value, reason: 'not-metrc' };
    }

    if (parsed.kind === 'full') {
        const hit = plants.find(p => plantTagCandidates(p).includes(parsed.value));
        if (hit) {
            return { kind: 'match', plant: hit, how: 'exact', matchedTag: parsed.value };
        }
        return { kind: 'not-found', query: parsed.value, queryKind: 'full' };
    }

    // Trailing-digit match (4–12 digits). Exact match takes precedence if a plant's
    // identifier literally equals the digits; otherwise suffix match.
    const exactHits = plants.filter(p => plantTagCandidates(p).includes(parsed.value));
    if (exactHits.length === 1) {
        return { kind: 'match', plant: exactHits[0], how: 'exact', matchedTag: parsed.value };
    }

    const suffixHits: Array<{ plant: T; matchedTag: string }> = [];
    for (const plant of plants) {
        const candidates = plantTagCandidates(plant);
        const matched = candidates.find(c => c.endsWith(parsed.value));
        if (matched) suffixHits.push({ plant, matchedTag: matched });
    }

    if (suffixHits.length === 1) {
        return { kind: 'match', plant: suffixHits[0].plant, how: 'suffix', matchedTag: suffixHits[0].matchedTag };
    }
    if (suffixHits.length > 1) {
        return { kind: 'ambiguous', query: parsed.value, matches: suffixHits.map(h => h.plant) };
    }
    return { kind: 'not-found', query: parsed.value, queryKind: 'suffix' };
}

export function formatPlantCell(plant: { row: number | null; col: number | null }): string {
    return plant.row != null && plant.col != null
        ? `R${plant.row + 1}·${plant.col + 1}`
        : 'Not placed on grid';
}

export function formatFoundLocation(
    plant: { row: number | null; col: number | null },
    roomName: string | null | undefined,
    showRoom: boolean,
): string {
    const cell = formatPlantCell(plant);
    if (showRoom && roomName) return `Found in ${roomName} · ${cell}`;
    if (showRoom) return `Found · ${cell}`;
    return cell;
}
