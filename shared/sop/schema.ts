/**
 * SOP document contract — the one shape the builder, the `sops` API and the
 * AI import all agree on.
 *
 * An SOP is a title + metadata + `SopContent`: an ordered list of sections,
 * each holding blocks (steps, text, checklists, callouts). Department is a
 * label from the RBAC department list, not a schema: every department gets
 * the same blocks, and per-department extras live in `StepDetails` packs that
 * the UI only offers when they make sense.
 *
 * Dependency-free (see shared/README.md). Everything a consumer might want to
 * change later is a constant in this folder: department labels, section kinds,
 * detail fields and the publish rules.
 */

import type { ReadDepartment } from '../rbac/readMatrix';

// ── Departments ────────────────────────────────────────────────────────────

export type SopDepartment = ReadDepartment;

/** Order SOP pickers show departments in. Reuses the RBAC keys so access rules line up. */
export const SOP_DEPARTMENTS: readonly SopDepartment[] = [
  'cultivation',
  'post_harvest',
  'trim',
  'extraction',
  'lab',
  'compliance',
  'procurement',
] as const;

export const SOP_DEPARTMENT_LABELS: Record<SopDepartment, string> = {
  cultivation: 'Cultivation',
  post_harvest: 'Post-harvest',
  trim: 'Trim',
  extraction: 'Extraction',
  lab: 'Lab',
  compliance: 'Compliance',
  procurement: 'Procurement',
};

/** Accent colour per department (brand palette: chameleon, macaw, lion, cardinal…). */
export const SOP_DEPARTMENT_COLORS: Record<SopDepartment, string> = {
  cultivation: '#3BB570',
  post_harvest: '#FA9E52',
  trim: '#1C9EFF',
  extraction: '#8B5CF6',
  lab: '#0EA5A4',
  compliance: '#DF5B59',
  procurement: '#959595',
};

/** Accent used when an SOP has no department (company-wide). */
export const SOP_GENERAL_COLOR = '#404040';

export function isSopDepartment(v: unknown): v is SopDepartment {
  return typeof v === 'string' && (SOP_DEPARTMENTS as readonly string[]).includes(v);
}

// ── Sections ───────────────────────────────────────────────────────────────

export type SectionKind = 'purpose' | 'scope' | 'roles' | 'safety' | 'materials' | 'procedure' | 'records' | 'custom';

export const SECTION_KINDS: readonly SectionKind[] = [
  'purpose', 'scope', 'roles', 'safety', 'materials', 'procedure', 'records', 'custom',
] as const;

export const SECTION_KIND_LABELS: Record<SectionKind, string> = {
  purpose: 'Purpose',
  scope: 'Scope',
  roles: 'Who does this',
  safety: 'Safety & PPE',
  materials: 'Materials & equipment',
  procedure: 'Procedure',
  records: 'Records',
  custom: 'Section',
};

/** One-line prompt shown inside an empty section so nobody stares at a blank. */
export const SECTION_KIND_HINTS: Record<SectionKind, string> = {
  purpose: 'Why does this SOP exist? One or two sentences.',
  scope: 'When and where this applies — and when it does not.',
  roles: 'Who performs it, who checks it.',
  safety: 'Hazards, PPE, what to do if something goes wrong.',
  materials: 'What to have ready before starting.',
  procedure: 'The steps, in order.',
  records: 'What gets logged, signed or filed when this is done.',
  custom: 'Anything else worth writing down.',
};

/** Sections a brand-new SOP starts with. Keep this short; the palette adds the rest. */
export const DEFAULT_SECTION_KINDS: readonly SectionKind[] = ['purpose', 'procedure'] as const;

// ── Blocks ─────────────────────────────────────────────────────────────────

export type CalloutTone = 'safety' | 'compliance' | 'tip';
export const CALLOUT_TONES: readonly CalloutTone[] = ['safety', 'compliance', 'tip'] as const;
export const CALLOUT_TONE_LABELS: Record<CalloutTone, string> = { safety: 'Safety', compliance: 'Compliance', tip: 'Tip' };

export type CheckInKind = 'weight' | 'timestamp' | 'photo';
export const CHECK_IN_KINDS: readonly CheckInKind[] = ['weight', 'timestamp', 'photo'] as const;
export const CHECK_IN_LABELS: Record<CheckInKind, string> = { weight: 'Record a weight', timestamp: 'Record the time', photo: 'Take a photo' };

export type CultivationPhase = 'nursery' | 'vegetative' | 'flowering' | 'drying';
export const CULTIVATION_PHASES: readonly CultivationPhase[] = ['nursery', 'vegetative', 'flowering', 'drying'] as const;
export const CULTIVATION_PHASE_LABELS: Record<CultivationPhase, string> = {
  nursery: 'Nursery', vegetative: 'Veg', flowering: 'Flower', drying: 'Dry / cure',
};

/**
 * Optional per-step details. Every field is optional and the builder hides a
 * field until it is set, so a step can stay "title + instructions" forever.
 */
export interface StepDetails {
  /** Hands-on minutes. */
  estMinutes?: number;
  /** Wall-clock minutes when the step runs longer than the hands-on time (cures, soaks, dry cycles). */
  elapsedMinutes?: number;
  /** Who does it (free text: "Lead trimmer", "Any technician"). */
  role?: string;
  equipment?: string[];
  supplies?: string[];
  ppe?: string[];
  /** Compliance gate — cannot be skipped when this SOP becomes tasks. */
  critical?: boolean;
  checkIn?: CheckInKind;
  /** Cultivation pack: when in the plant's life this happens. */
  cultivation?: { phase: CultivationPhase; week: number; day?: number };
  /** Extraction pack: material in → material out (product-catalog names) and expected yield. */
  extraction?: { inputType?: string; outputType?: string; yieldPct?: number };
}

export interface StepBlock {
  type: 'step';
  id: string;
  title: string;
  instructions?: string;
  details?: StepDetails;
}

export interface TextBlock {
  type: 'text';
  id: string;
  text: string;
}

export interface ChecklistItem { id: string; text: string }

export interface ChecklistBlock {
  type: 'checklist';
  id: string;
  title?: string;
  items: ChecklistItem[];
}

export interface CalloutBlock {
  type: 'callout';
  id: string;
  tone: CalloutTone;
  text: string;
}

/** Blocks that live inside a section. */
export type SopBlock = StepBlock | TextBlock | ChecklistBlock | CalloutBlock;
export type SopBlockType = SopBlock['type'];

export const SOP_BLOCK_TYPES: readonly SopBlockType[] = ['step', 'text', 'checklist', 'callout'] as const;
export const SOP_BLOCK_LABELS: Record<SopBlockType, string> = { step: 'Step', text: 'Text', checklist: 'Checklist', callout: 'Callout' };

export interface SopSection {
  type: 'section';
  id: string;
  kind: SectionKind;
  title: string;
  blocks: SopBlock[];
}

export const SOP_CONTENT_VERSION = 1 as const;

export interface SopContent {
  version: typeof SOP_CONTENT_VERSION;
  /** One-line summary shown on the SOP card. */
  summary?: string;
  sections: SopSection[];
}

export type SopStatus = 'draft' | 'published' | 'archived';
export const SOP_STATUSES: readonly SopStatus[] = ['draft', 'published', 'archived'] as const;

// ── Detail field registry (drives "+ Add detail") ─────────────────────────

export type DetailFieldKey = keyof StepDetails;

export interface DetailFieldDef {
  key: DetailFieldKey;
  label: string;
  /** Short hint under the field in the drawer. */
  hint?: string;
  kind: 'minutes' | 'text' | 'list' | 'toggle' | 'checkIn' | 'cultivation' | 'extraction';
  /** When set, the field is only offered for SOPs in these departments ("detail packs"). */
  departments?: readonly SopDepartment[];
}

export const DETAIL_FIELDS: readonly DetailFieldDef[] = [
  { key: 'estMinutes', label: 'Time', hint: 'Hands-on minutes', kind: 'minutes' },
  { key: 'elapsedMinutes', label: 'Wait time', hint: 'Minutes before the next step can start', kind: 'minutes' },
  { key: 'role', label: 'Who', hint: 'Role or person', kind: 'text' },
  { key: 'equipment', label: 'Equipment', kind: 'list' },
  { key: 'supplies', label: 'Supplies', kind: 'list' },
  { key: 'ppe', label: 'PPE', kind: 'list' },
  { key: 'checkIn', label: 'Check-in', hint: 'What to record before moving on', kind: 'checkIn' },
  { key: 'critical', label: 'Critical', hint: 'Compliance gate, cannot be skipped', kind: 'toggle' },
  { key: 'cultivation', label: 'Plant timing', hint: 'Phase and week', kind: 'cultivation', departments: ['cultivation'] },
  { key: 'extraction', label: 'Material in / out', hint: 'Input, output, expected yield', kind: 'extraction', departments: ['extraction', 'lab'] },
] as const;

export function detailFieldsFor(department: SopDepartment | null | undefined): DetailFieldDef[] {
  return DETAIL_FIELDS.filter(f => !f.departments || (department != null && f.departments.includes(department)));
}

// ── Publish rules ──────────────────────────────────────────────────────────

/** Deliberately minimal: a title, a purpose and at least one step. Change here, nowhere else. */
export const PUBLISH_RULES = {
  requireTitle: true,
  requirePurpose: true,
  minSteps: 1,
} as const;

// ── Limits (shared by the validator and the import prompt) ────────────────

export const SOP_LIMITS = {
  title: 200,
  summary: 300,
  sectionTitle: 120,
  blockTitle: 200,
  text: 4000,
  listItem: 120,
  listItems: 50,
  blocksPerSection: 200,
  sections: 40,
  tags: 20,
} as const;

// ── Ids ────────────────────────────────────────────────────────────────────

let counter = 0;
/** Short ids, unique within a document (and comfortably across a session). */
export function newBlockId(prefix = 'b'): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// ── Constructors ───────────────────────────────────────────────────────────

export function newSection(kind: SectionKind, title?: string): SopSection {
  return { type: 'section', id: newBlockId('s'), kind, title: title ?? SECTION_KIND_LABELS[kind], blocks: [] };
}

export function newBlock(type: SopBlockType): SopBlock {
  const id = newBlockId();
  switch (type) {
    case 'step': return { type: 'step', id, title: '' };
    case 'text': return { type: 'text', id, text: '' };
    case 'checklist': return { type: 'checklist', id, items: [{ id: newBlockId('i'), text: '' }] };
    case 'callout': return { type: 'callout', id, tone: 'safety', text: '' };
  }
}

export function emptySopContent(): SopContent {
  return { version: SOP_CONTENT_VERSION, sections: DEFAULT_SECTION_KINDS.map(k => newSection(k)) };
}

// ── Queries ────────────────────────────────────────────────────────────────

export function allSteps(content: SopContent): StepBlock[] {
  const out: StepBlock[] = [];
  for (const s of content.sections) for (const b of s.blocks) if (b.type === 'step') out.push(b);
  return out;
}

export function countSteps(content: SopContent): number {
  return allSteps(content).length;
}

/** Total hands-on minutes across steps that declare one (0 when none do). */
export function totalEstMinutes(content: SopContent): number {
  return allSteps(content).reduce((sum, s) => sum + (s.details?.estMinutes ?? 0), 0);
}

function hasText(v: string | undefined): boolean {
  return typeof v === 'string' && v.trim().length > 0;
}

function sectionHasContent(s: SopSection): boolean {
  return s.blocks.some(b => {
    switch (b.type) {
      case 'step': return hasText(b.title) || hasText(b.instructions);
      case 'text': return hasText(b.text);
      case 'callout': return hasText(b.text);
      case 'checklist': return b.items.some(i => hasText(i.text));
    }
  });
}

/** Problems that block publishing, as sentences the builder shows as-is. Empty = ready. */
export function publishProblems(title: string, content: SopContent): string[] {
  const problems: string[] = [];
  if (PUBLISH_RULES.requireTitle && !hasText(title)) problems.push('Give the SOP a title.');
  if (PUBLISH_RULES.requirePurpose) {
    const purpose = content.sections.find(s => s.kind === 'purpose');
    if (!purpose || !sectionHasContent(purpose)) problems.push('Write a sentence under Purpose.');
  }
  const steps = allSteps(content).filter(s => hasText(s.title));
  if (steps.length < PUBLISH_RULES.minSteps) {
    problems.push(PUBLISH_RULES.minSteps === 1 ? 'Add at least one step with a title.' : `Add at least ${PUBLISH_RULES.minSteps} steps with titles.`);
  }
  return problems;
}

// ── Validation / normalisation ────────────────────────────────────────────

export type SopValidation = { ok: true; content: SopContent } | { ok: false; errors: string[] };

const clip = (v: unknown, max: number): string => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const optText = (v: unknown, max: number): string | undefined => {
  const s = clip(v, max).trim();
  return s ? s : undefined;
};
const optNumber = (v: unknown, min = 0, max = 1_000_000): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return Math.round(n * 100) / 100;
};
const optList = (v: unknown): string[] | undefined => {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : [];
  const items = arr.map(x => clip(x, SOP_LIMITS.listItem).trim()).filter(Boolean).slice(0, SOP_LIMITS.listItems);
  return items.length ? items : undefined;
};
const idOf = (v: unknown, prefix: string, seen: Set<string>): string => {
  let id = typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : newBlockId(prefix);
  while (seen.has(id)) id = newBlockId(prefix);
  seen.add(id);
  return id;
};

function normalizeDetails(raw: unknown): StepDetails | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  const out: StepDetails = {};
  const estMinutes = optNumber(d.estMinutes, 0, 100_000);
  if (estMinutes !== undefined && estMinutes > 0) out.estMinutes = estMinutes;
  const elapsedMinutes = optNumber(d.elapsedMinutes, 0, 1_000_000);
  if (elapsedMinutes !== undefined && elapsedMinutes > 0) out.elapsedMinutes = elapsedMinutes;
  const role = optText(d.role, SOP_LIMITS.listItem);
  if (role) out.role = role;
  for (const key of ['equipment', 'supplies', 'ppe'] as const) {
    const list = optList(d[key]);
    if (list) out[key] = list;
  }
  if (d.critical === true) out.critical = true;
  if (typeof d.checkIn === 'string' && (CHECK_IN_KINDS as readonly string[]).includes(d.checkIn)) out.checkIn = d.checkIn as CheckInKind;
  if (d.cultivation && typeof d.cultivation === 'object') {
    const c = d.cultivation as Record<string, unknown>;
    const phase = typeof c.phase === 'string' && (CULTIVATION_PHASES as readonly string[]).includes(c.phase) ? (c.phase as CultivationPhase) : undefined;
    const week = optNumber(c.week, 1, 52);
    if (phase && week !== undefined) {
      out.cultivation = { phase, week: Math.round(week) };
      const day = optNumber(c.day, 1, 366);
      if (day !== undefined) out.cultivation.day = Math.round(day);
    }
  }
  if (d.extraction && typeof d.extraction === 'object') {
    const e = d.extraction as Record<string, unknown>;
    const inputType = optText(e.inputType, SOP_LIMITS.listItem);
    const outputType = optText(e.outputType, SOP_LIMITS.listItem);
    const yieldPct = optNumber(e.yieldPct, 0, 100);
    if (inputType || outputType || yieldPct !== undefined) {
      out.extraction = {};
      if (inputType) out.extraction.inputType = inputType;
      if (outputType) out.extraction.outputType = outputType;
      if (yieldPct !== undefined) out.extraction.yieldPct = yieldPct;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeBlock(raw: unknown, seen: Set<string>): SopBlock | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const type = typeof b.type === 'string' ? b.type : 'step';
  switch (type) {
    case 'step': {
      const out: StepBlock = { type: 'step', id: idOf(b.id, 'b', seen), title: clip(b.title ?? b.name, SOP_LIMITS.blockTitle).trim() };
      const instructions = optText(b.instructions ?? b.description, SOP_LIMITS.text);
      if (instructions) out.instructions = instructions;
      const details = normalizeDetails(b.details);
      if (details) out.details = details;
      return out;
    }
    case 'text': {
      return { type: 'text', id: idOf(b.id, 'b', seen), text: clip(b.text, SOP_LIMITS.text) };
    }
    case 'callout': {
      const tone = typeof b.tone === 'string' && (CALLOUT_TONES as readonly string[]).includes(b.tone) ? (b.tone as CalloutTone) : 'tip';
      return { type: 'callout', id: idOf(b.id, 'b', seen), tone, text: clip(b.text, SOP_LIMITS.text) };
    }
    case 'checklist': {
      const rawItems = Array.isArray(b.items) ? b.items : [];
      const items: ChecklistItem[] = rawItems
        .slice(0, SOP_LIMITS.listItems)
        .map((it): ChecklistItem => {
          const o = (it && typeof it === 'object' ? it : { text: it }) as Record<string, unknown>;
          return { id: idOf(o.id, 'i', seen), text: clip(o.text, SOP_LIMITS.listItem) };
        });
      const out: ChecklistBlock = { type: 'checklist', id: idOf(b.id, 'b', seen), items: items.length ? items : [{ id: idOf(undefined, 'i', seen), text: '' }] };
      const title = optText(b.title, SOP_LIMITS.blockTitle);
      if (title) out.title = title;
      return out;
    }
    default:
      return null;
  }
}

/**
 * Coerce anything JSON-shaped (a saved document, an older draft, or the AI's
 * import output) into a valid `SopContent`. Unknown block types are dropped,
 * strings are clipped to `SOP_LIMITS`, ids are made unique. Only a wholly
 * unusable input fails.
 */
export function validateSopContent(raw: unknown): SopValidation {
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['Content must be an object.'] };
  const o = raw as Record<string, unknown>;
  const rawSections = Array.isArray(o.sections) ? o.sections : null;
  if (!rawSections) return { ok: false, errors: ['Content needs a "sections" array.'] };
  const seen = new Set<string>();
  const sections: SopSection[] = [];
  for (const rs of rawSections.slice(0, SOP_LIMITS.sections)) {
    if (!rs || typeof rs !== 'object') continue;
    const s = rs as Record<string, unknown>;
    const kind = typeof s.kind === 'string' && (SECTION_KINDS as readonly string[]).includes(s.kind) ? (s.kind as SectionKind) : 'custom';
    const blocks = (Array.isArray(s.blocks) ? s.blocks : [])
      .slice(0, SOP_LIMITS.blocksPerSection)
      .map(b => normalizeBlock(b, seen))
      .filter((b): b is SopBlock => b !== null);
    sections.push({
      type: 'section',
      id: idOf(s.id, 's', seen),
      kind,
      title: clip(s.title, SOP_LIMITS.sectionTitle).trim() || SECTION_KIND_LABELS[kind],
      blocks,
    });
  }
  const content: SopContent = { version: SOP_CONTENT_VERSION, sections };
  const summary = optText(o.summary, SOP_LIMITS.summary);
  if (summary) content.summary = summary;
  return { ok: true, content };
}
