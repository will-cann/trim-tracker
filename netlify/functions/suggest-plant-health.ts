import { Handler } from '@netlify/functions';
import { resolveContext, authorize } from './utils/auth';
import { PHOTO_MEDIA_TYPES, MAX_PHOTO_BYTES } from './utils/photoStore';
import { DEFAULT_DOC_MODEL, askClaudeAboutDocument, extractJson, str } from './utils/documentParse';
import { CONTAMINANT_MAP, normalizeContaminant, clampSeverity } from '../../shared/plantMap/health';
import { ROT_SCORE_SCALE, rotScoreToSeverity } from '../../shared/plantMap/roomSheet';

/**
 * Vision prefill for plant health reporting: inspects one photo from a grower's
 * phone and proposes a contaminant key, severity (and bud-rot score when
 * botrytis), confidence, and short observation note. Never writes to the
 * database — the grower always reviews and confirms before logging.
 */

export type SuggestionConfidence = 'high' | 'medium' | 'low';

export interface PlantHealthSuggestion {
    contaminant: string | null;
    severity: number | null;
    /** Snapped to the operator's 0.5 / 1 / 2 / 3 bud-rot scale when contaminant is botrytis. */
    rotScore: number | null;
    confidence: SuggestionConfidence;
    /** Short plain-language explanation shown to the grower in the suggestion banner. */
    summary: string;
    /** Concise observation note suitable for pre-filling the Notes field. */
    suggestedNote: string | null;
}

const VALID_ROT_SCORES = ROT_SCORE_SCALE.map(s => s.score);
/** Base64 expansion of MAX_PHOTO_BYTES (~2.4 MB). */
const MAX_BASE64_CHARS = Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 128;

const CATALOG_PROMPT_LINES = Object.entries(CONTAMINANT_MAP)
    .map(([key, info]) => `- "${key}": ${info.label} (${info.category})`)
    .join('\n');

const ROT_SCALE_PROMPT_LINES = ROT_SCORE_SCALE
    .map(l => `- ${l.score}: ${l.label} — ${l.meaning}`)
    .join('\n');

const SYSTEM_PROMPT = `You assist commercial cannabis cultivation technicians inspecting canopy photos for plant health issues.

Return ONLY a JSON object, no prose, shaped exactly like:
{
  "contaminant": "<key from catalog>" | null,
  "severity": 1 | 2 | 3 | 4 | 5 | null,
  "rotScore": 0.5 | 1 | 2 | 3 | null,
  "confidence": "high" | "medium" | "low",
  "summary": "One short sentence describing what is visible in the photo.",
  "suggestedNote": "Concise grower log note (under 140 chars), or null if no issue spotted."
}

Allowed contaminant keys (use ONLY these exact keys, or null if the plant looks healthy or the photo is too blurry/unrelated):
${CATALOG_PROMPT_LINES}

Severity scale (1–5):
- 1: Trace (first subtle spot or isolated sign)
- 2: Minor (small localized patch, easy to spot)
- 3: Moderate (clear spread on multiple leaves/sites)
- 4: Severe (heavy damage or major cola/canopy involvement)
- 5: Critical (widespread / unsalvageable)

When contaminant is "botrytis", also set "rotScore" using the operator's bud-rot scale:
${ROT_SCALE_PROMPT_LINES}
When contaminant is NOT "botrytis", set "rotScore" to null.

Rules:
- Never guess or invent a disease if the plant looks healthy or the photo is unclear, dark, or not a plant; return "contaminant": null, "severity": null, "rotScore": null, "confidence": "low", and explain briefly in "summary".
- Be conservative with "high" confidence — use it only when classic visual hallmarks are clearly in focus (e.g. fuzzy grey-brown botrytis mycelium inside a cola, white powdery mildew patches on fan leaves, stippling/webbing for spider mites, silver streaks for thrips).
- Keep "summary" factual, concise, and helpful to a grower who will double-check in person.`;

interface SuggestRequestBody {
    mediaType?: string;
    data?: string;
    strainName?: string;
    growthPhase?: string;
    isTableRoom?: boolean;
}

function snapRotScore(raw: unknown): number | null {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? parseFloat(raw) : NaN;
    if (!Number.isFinite(n) || n <= 0) return null;
    let best = VALID_ROT_SCORES[0];
    let bestDiff = Math.abs(n - best);
    for (const candidate of VALID_ROT_SCORES) {
        const diff = Math.abs(n - candidate);
        if (diff < bestDiff) {
            best = candidate;
            bestDiff = diff;
        }
    }
    return best;
}

function severityToSnappedRotScore(severity: number): number {
    if (severity >= 5) return 3;
    if (severity >= 4) return 2;
    if (severity >= 2) return 1;
    return 0.5;
}

export function normalizeSuggestion(raw: unknown): PlantHealthSuggestion {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const rawContaminant = typeof o.contaminant === 'string' && o.contaminant.trim() ? o.contaminant.trim() : null;
    const contaminant = rawContaminant ? normalizeContaminant(rawContaminant) : null;

    const rawConf = typeof o.confidence === 'string' ? o.confidence.trim().toLowerCase() : '';
    const confidence: SuggestionConfidence =
        rawConf === 'high' || rawConf === 'medium' || rawConf === 'low' ? rawConf : 'low';

    const summary = (str(o.summary) ?? (contaminant
        ? `Possible ${CONTAMINANT_MAP[contaminant].label.toLowerCase()} visible in photo.`
        : 'No clear plant health issue spotted in this photo.')).slice(0, 300);

    if (!contaminant) {
        return {
            contaminant: null,
            severity: null,
            rotScore: null,
            confidence,
            summary,
            suggestedNote: null,
        };
    }

    let rotScore: number | null = null;
    let severity: number;

    if (contaminant === 'botrytis') {
        const snapped = snapRotScore(o.rotScore);
        if (snapped != null) {
            rotScore = snapped;
            severity = rotScoreToSeverity(snapped);
        } else {
            const clamped = clampSeverity(o.severity, 2);
            rotScore = severityToSnappedRotScore(clamped);
            severity = rotScoreToSeverity(rotScore);
        }
    } else {
        severity = clampSeverity(o.severity, 3);
    }

    const rawNote = str(o.suggestedNote);
    const suggestedNote = rawNote ? rawNote.slice(0, 300) : null;

    return {
        contaminant,
        severity,
        rotScore,
        confidence,
        summary,
        suggestedNote,
    };
}

function stripDataUrlPrefix(value: string): string {
    return value.startsWith('data:') && value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
}

const json = (statusCode: number, body: unknown) => ({
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
});

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, body: 'Method Not Allowed' };
    }

    try {
        const context = await resolveContext(event.headers.authorization);
        if (!context) return json(401, { error: 'Unauthorized' });
        const denied = authorize(context, 'technician');
        if (denied) return denied;

        const apiKey = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY;
        if (!apiKey) {
            return json(500, { error: 'Photo suggestions are not configured on this deploy (no Claude API key).' });
        }

        const body: SuggestRequestBody = JSON.parse(event.body || '{}');
        const mediaType = typeof body.mediaType === 'string' ? body.mediaType.trim().toLowerCase() : '';
        if (!PHOTO_MEDIA_TYPES.has(mediaType)) {
            return json(400, { error: `Unsupported image type. Use one of: ${[...PHOTO_MEDIA_TYPES].join(', ')}` });
        }
        const rawData = typeof body.data === 'string' ? stripDataUrlPrefix(body.data).trim() : '';
        if (!rawData || !/^[A-Za-z0-9+/=\s]+$/.test(rawData)) {
            return json(400, { error: 'data (base64 image bytes) is required.' });
        }
        if (rawData.length > MAX_BASE64_CHARS) {
            return json(413, { error: 'Photo is too large to analyze. Resize below 1.8 MB first.' });
        }

        const contextHints = [
            body.strainName ? `Strain: ${String(body.strainName).slice(0, 80)}` : null,
            body.growthPhase ? `Phase: ${String(body.growthPhase).slice(0, 40)}` : null,
            body.isTableRoom ? 'Logged on a flowering table (bud rot is scored on the 0.5–3 scale).' : null,
        ].filter(Boolean);

        const instruction = [
            'Inspect this plant photo and suggest the most likely health issue, severity, and a short observation note for the grower to confirm.',
            ...contextHints,
        ].join(' ');

        const model = process.env.HEALTH_VISION_MODEL || DEFAULT_DOC_MODEL;
        const reply = await askClaudeAboutDocument({
            apiKey,
            model,
            system: SYSTEM_PROMPT,
            maxTokens: 1024,
            content: [
                { type: 'image', source: { type: 'base64', media_type: mediaType, data: rawData } },
                { type: 'text', text: instruction },
            ],
        });

        if (!reply.ok) {
            console.error('suggest-plant-health: Anthropic error', reply.status, reply.detail);
            return json(502, { error: `Could not analyze the photo right now (AI service ${reply.status}). Try again or pick the issue manually.` });
        }

        let suggestion: PlantHealthSuggestion;
        try {
            suggestion = normalizeSuggestion(extractJson(reply.text));
        } catch (err) {
            console.error('suggest-plant-health: bad model JSON', err, reply.text.slice(0, 300));
            return json(502, { error: 'Could not read the AI suggestion for this photo. Please choose the issue manually.' });
        }

        return json(200, { success: true, suggestion });
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error('suggest-plant-health error:', msg);
        return json(500, { error: 'Failed to analyze plant photo', detail: msg });
    }
};
