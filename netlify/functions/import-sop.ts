import { Handler } from '@netlify/functions';
import { resolveContext } from './utils/auth';
import { canCreateSop } from '../../shared/sop/access';
import { AiCreditsError, billingErrorResponse, withAiCredits } from './utils/aiCredits';
import { askClaudeAboutDocument, DEFAULT_DOC_MODEL, documentContent, extractJson, str, type DocumentBody } from './utils/documentParse';
import {
    CALLOUT_TONES, CHECK_IN_KINDS, CULTIVATION_PHASES, SECTION_KINDS, SOP_DEPARTMENTS, SOP_LIMITS,
    isSopDepartment, validateSopContent,
} from '../../shared/sop/schema';
import type { ImportSopRequest, ImportSopResponse, SopImportMode } from '../../shared/sop/types';

/**
 * Turns an existing SOP (PDF, photo of a binder page, pasted text), a one-line
 * request ("SOP for cleaning the trim room") or a messy draft into a document
 * in the NeuroCann SOP shape (shared/sop/schema.ts). Never saves anything:
 * the builder opens the result as a draft for review.
 *
 * DOCX is not read here (no parser on either side yet); the client tells the
 * user to export as PDF.
 */

const MODEL = process.env.SOP_IMPORT_MODEL || DEFAULT_DOC_MODEL;

const json = (statusCode: number, body: unknown) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const SYSTEM_PROMPT = `You rebuild cannabis facility Standard Operating Procedures into NeuroCann's SOP format. NeuroCann is a cultivation / extraction / post-harvest operations app; its SOPs are read by technicians on a phone, so write plainly, one action per step, present tense, no filler.

Return ONLY a JSON object, no prose, shaped exactly like:
{
  "title": "Trim Room Daily Sanitation",
  "department": "trim",
  "summary": "End-of-shift clean-down of the trim room.",
  "content": {
    "version": 1,
    "sections": [
      { "type": "section", "kind": "purpose", "title": "Purpose", "blocks": [ { "type": "text", "text": "Keep the trim room food-safe and free of cross-contamination between strains." } ] },
      { "type": "section", "kind": "safety", "title": "Safety & PPE", "blocks": [ { "type": "callout", "tone": "safety", "text": "Wear nitrile gloves and eye protection when handling sanitizer." } ] },
      { "type": "section", "kind": "materials", "title": "Materials & equipment", "blocks": [ { "type": "checklist", "title": "Have ready", "items": [ { "text": "Food-grade sanitizer" }, { "text": "Lint-free cloths" } ] } ] },
      { "type": "section", "kind": "procedure", "title": "Procedure", "blocks": [
        { "type": "step", "title": "Clear all surfaces", "instructions": "Move trays, scissors and bins to the wash station.", "details": { "estMinutes": 5 } },
        { "type": "step", "title": "Spray sanitizer on every work surface", "instructions": "Leave for the contact time printed on the label.", "details": { "estMinutes": 3, "elapsedMinutes": 10, "ppe": ["Nitrile gloves"], "critical": true } },
        { "type": "step", "title": "Log the clean in the sanitation record", "details": { "checkIn": "timestamp" } }
      ] },
      { "type": "section", "kind": "records", "title": "Records", "blocks": [ { "type": "text", "text": "Sanitation log, signed by the lead." } ] }
    ]
  },
  "confidence": 0.85,
  "notes": ["The source had no PPE section; added one from the sanitizer label line."],
  "unmapped": ["Paragraph about 2019 staffing that no longer applies."]
}

Vocabulary:
- section.kind ∈ ${JSON.stringify(SECTION_KINDS)}. Use "custom" (with your own title) for anything that is not one of the named kinds. Every document needs a "purpose" section and a "procedure" section with at least one step; add them empty (or with a one-line best guess flagged in notes) when the source lacks them.
- block.type ∈ step | text | checklist | callout. Steps go in the procedure section (and any other section that lists actions). Paragraphs are text. Lists of things to have or check are checklists. Warnings are callouts with tone ∈ ${JSON.stringify(CALLOUT_TONES)}.
- step.details is optional and every key inside it is optional: estMinutes (hands-on minutes), elapsedMinutes (wait / cure / dry time), role (who), equipment[], supplies[], ppe[], critical (true only for compliance gates the source marks as mandatory / do-not-skip), checkIn ∈ ${JSON.stringify(CHECK_IN_KINDS)} (only when the source says to record a weight, time or photo), cultivation { phase ∈ ${JSON.stringify(CULTIVATION_PHASES)}, week, day? } for plant-lifecycle timing, extraction { inputType, outputType, yieldPct? } for material in/out. Do not invent details the source does not state; leave the key out.
- department ∈ ${JSON.stringify(SOP_DEPARTMENTS)} or null when it is company-wide or unclear.

Rules:
- Preserve every substantive instruction from the source; split compound sentences into separate steps; keep numbers, temperatures, concentrations, durations and product names exactly.
- Strip boilerplate (document control tables, page headers, signatures). Put revision history or approvals in notes, not in content.
- Titles: short imperative phrases ("Weigh the wet trim"), max ${SOP_LIMITS.blockTitle} characters. Text blocks max ${SOP_LIMITS.text} characters.
- confidence: 1.0 = everything mapped cleanly, 0.5 = large parts guessed or unreadable, lower if the document is not an SOP.
- notes: one short sentence per thing you added, guessed, merged or dropped. Empty array when nothing to say.
- unmapped: short quotes of source passages you could not place. Empty array when none.
- If the input is not a procedure at all, return a minimal document (purpose + one step saying what is missing), confidence 0.1, and explain in notes.`;

const MODE_INSTRUCTION: Record<SopImportMode, string> = {
    import: 'Rebuild this document as a NeuroCann SOP.',
    describe: 'Write a complete, realistic NeuroCann SOP for the request below. Use industry-standard practice for a licensed cannabis facility and say in notes that the content is a starting draft to be checked by the department lead.',
    tidy: 'This is an existing NeuroCann SOP draft. Tighten the wording, split compound steps, move safety warnings into callouts and fill obvious gaps, keeping every instruction and all numbers. Do not change the meaning.',
};

export function normalizeImport(raw: unknown): ImportSopResponse {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const validated = validateSopContent(o.content);
    const content = validated.ok ? validated.content : { version: 1 as const, sections: [] };
    const summary = str(o.summary);
    if (summary && !content.summary) content.summary = summary.slice(0, SOP_LIMITS.summary);
    const confidenceRaw = typeof o.confidence === 'number' ? o.confidence : typeof o.confidence === 'string' ? parseFloat(o.confidence) : NaN;
    const confidence = Number.isFinite(confidenceRaw) ? Math.min(1, Math.max(0, confidenceRaw)) : 0.5;
    const list = (v: unknown): string[] => (Array.isArray(v) ? v : []).map(x => (typeof x === 'string' ? x.trim() : '')).filter(Boolean).slice(0, 30).map(s => s.slice(0, 400));
    return {
        title: (str(o.title) ?? 'Imported SOP').slice(0, SOP_LIMITS.title),
        department: isSopDepartment(o.department) ? o.department : null,
        content,
        confidence,
        notes: list(o.notes),
        unmapped: list(o.unmapped),
    };
}

export const handler: Handler = async (event) => {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
    try {
        const ctx = await resolveContext(event.headers.authorization);
        if (!ctx) return json(401, { error: 'Unauthorized' });
        if (!canCreateSop(ctx.role, ctx.departments)) return json(403, { error: 'Only department managers and directors can import SOPs.' });

        const apiKey = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY;
        if (!apiKey) return json(500, { error: 'SOP import is not configured on this deploy (no Claude API key).' });

        let body: ImportSopRequest;
        try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { error: 'Invalid JSON body.' }); }
        const mode: SopImportMode = body.mode === 'describe' || body.mode === 'tidy' ? body.mode : 'import';
        const mediaType = body.mediaType ?? '';
        if (/wordprocessingml|msword|\.docx?$/i.test(`${mediaType} ${body.fileName ?? ''}`) && !body.text) {
            return json(400, { error: 'Word documents are not supported yet. Export it as a PDF (File → Save as → PDF) and drop that in.' });
        }

        const docBody: DocumentBody = { fileName: body.fileName, mediaType: body.mediaType, data: body.data, text: body.text };
        const departmentHint = isSopDepartment(body.department) ? ` File it under the "${body.department}" department unless the content clearly belongs elsewhere.` : '';
        const doc = documentContent(docBody, 'SOP', MODE_INSTRUCTION[mode] + departmentHint);
        if (!doc.ok) return json(400, { error: doc.error.replace('Use PDF, JPG, PNG, or CSV.', 'Use PDF, JPG or PNG, or paste the text.') });

        let res;
        try {
            res = await withAiCredits({ companyId: ctx.companyId, userId: ctx.userId, workflow: 'sop_import' }, async (meter) => {
                const out = await askClaudeAboutDocument({ apiKey, model: MODEL, system: SYSTEM_PROMPT, content: doc.content, maxTokens: 16_000 });
                if (out.ok && out.usage) meter.usage(out.model, out.usage);
                return out;
            });
        } catch (err) {
            if (err instanceof AiCreditsError) return billingErrorResponse(err);
            throw err;
        }
        if (!res.ok) {
            console.error('import-sop: Anthropic error', res.status, res.detail);
            return json(502, { error: `Could not read the document right now (AI service ${res.status}). Try again in a moment.` });
        }

        let parsed: ImportSopResponse;
        try {
            parsed = normalizeImport(extractJson(res.text));
        } catch (err) {
            console.error('import-sop: bad model JSON', err, res.text.slice(0, 300));
            return json(502, { error: 'The document came back in a shape I could not read. Try a clearer scan or paste the text.' });
        }
        if (parsed.content.sections.length === 0) {
            return json(422, { error: 'I could not find a procedure in that document.', notes: parsed.notes });
        }
        return json(200, parsed);
    } catch (error) {
        console.error('import-sop error:', error);
        return json(500, { error: 'Internal server error' });
    }
};
