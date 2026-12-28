/**
 * Wire DTOs for the `sops` and `import-sop` functions.
 */

import type { SopContent, SopDepartment, SopStatus } from './schema';

export interface SopSummary {
  id: string;
  title: string;
  department: SopDepartment | null;
  tags: string[];
  status: SopStatus;
  summary: string | null;
  stepCount: number;
  sectionCount: number;
  /** Hands-on minutes summed over steps that declare one. */
  estMinutes: number;
  currentVersionNo: number | null;
  /** Published, but the draft has been edited since. */
  hasDraftChanges: boolean;
  ownerUserId: string | null;
  updatedAt: string;
  publishedAt: string | null;
  /** Whether the caller may edit / publish / archive this SOP (from shared/sop/access). */
  canEdit: boolean;
}

export interface SopVersionSummary {
  id: string;
  versionNo: number;
  changeNote: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface SopDetail extends SopSummary {
  /** The working copy the builder edits. */
  content: SopContent;
  versions: SopVersionSummary[];
  /** Extraction run templates (`process_templates`) that point at this SOP. */
  linkedTemplates: Array<{ id: string; name: string }>;
}

export interface CreateSopRequest {
  title: string;
  department?: SopDepartment | null;
  tags?: string[];
  content?: SopContent;
  /** Set when the document came out of `import-sop`, for the audit trail. */
  source?: 'blank' | 'import' | 'describe';
}

export interface UpdateSopRequest {
  id: string;
  title?: string;
  department?: SopDepartment | null;
  tags?: string[];
  content?: SopContent;
  /** Attach / detach extraction run templates. */
  linkTemplateIds?: string[];
}

export interface PublishSopRequest {
  id: string;
  changeNote?: string;
}

export type SopsListResponse = { sops: SopSummary[] };
export type SopResponse = { sop: SopDetail };

// ── import-sop ────────────────────────────────────────────────────────────

export type SopImportMode = 'import' | 'describe' | 'tidy';

export interface ImportSopRequest {
  mode?: SopImportMode;
  fileName?: string;
  mediaType?: string;
  /** base64 bytes for PDF / image. */
  data?: string;
  /** Pasted or extracted text; for `describe`, the one-line request; for `tidy`, the current SOP as text. */
  text?: string;
  /** Hint so the model files it under the right department. */
  department?: SopDepartment | null;
}

export interface ImportSopResponse {
  title: string;
  department: SopDepartment | null;
  content: SopContent;
  /** 0–1: how much of the source the model believes it captured. */
  confidence: number;
  /** What the model had to add, guess or leave out — shown in the review banner. */
  notes: string[];
  /** Source passages it could not place anywhere. */
  unmapped: string[];
}
