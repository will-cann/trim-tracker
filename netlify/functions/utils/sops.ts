/**
 * Row mapping and request parsing for the `sops` function. No I/O here so the
 * rules are testable without a database.
 */

import type { AuthenticatedContext } from './auth';
import { canEditSop } from '../../../shared/sop/access';
import {
    SOP_LIMITS,
    countSteps,
    isSopDepartment,
    totalEstMinutes,
    validateSopContent,
    type SopContent,
    type SopDepartment,
    type SopStatus,
} from '../../../shared/sop/schema';
import type { CreateSopRequest, PublishSopRequest, SopDetail, SopSummary, SopVersionSummary, UpdateSopRequest } from '../../../shared/sop/types';

export interface SopRow {
    id: string;
    title: string;
    department: string | null;
    tags: string[] | null;
    status: SopStatus;
    draft_content: unknown;
    current_version_id: string | null;
    current_version_no?: number | string | null;
    owner_user_id: string | null;
    content_updated_at: string | Date;
    published_at: string | Date | null;
    updated_at: string | Date;
}

export interface SopVersionRow {
    id: string;
    version_no: number | string;
    change_note: string | null;
    created_by: string | null;
    created_at: string | Date;
}

const iso = (v: string | Date | null | undefined): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/** Draft content as stored, coerced through the validator so a hand-edited row never breaks the builder. */
export function contentFromRow(raw: unknown): SopContent {
    const parsed = typeof raw === 'string' ? safeJson(raw) : raw;
    const v = validateSopContent(parsed);
    return v.ok ? v.content : { version: 1, sections: [] };
}

function safeJson(s: string): unknown {
    try { return JSON.parse(s); } catch { return null; }
}

export function summaryFromRow(row: SopRow, ctx: Pick<AuthenticatedContext, 'role' | 'departments'>): SopSummary {
    const content = contentFromRow(row.draft_content);
    const department = isSopDepartment(row.department) ? row.department : null;
    const publishedAt = iso(row.published_at);
    const contentUpdatedAt = iso(row.content_updated_at);
    const versionNo = row.current_version_no == null ? null : Number(row.current_version_no);
    return {
        id: String(row.id),
        title: row.title,
        department,
        tags: Array.isArray(row.tags) ? row.tags : [],
        status: row.status,
        summary: content.summary ?? null,
        stepCount: countSteps(content),
        sectionCount: content.sections.length,
        estMinutes: totalEstMinutes(content),
        currentVersionNo: versionNo,
        hasDraftChanges: row.status === 'published' && !!publishedAt && !!contentUpdatedAt && contentUpdatedAt > publishedAt,
        ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
        updatedAt: iso(row.updated_at) ?? new Date().toISOString(),
        publishedAt,
        canEdit: canEditSop(ctx.role, ctx.departments, department),
    };
}

export function detailFromRow(
    row: SopRow,
    versions: SopVersionRow[],
    linkedTemplates: Array<{ id: string; name: string }>,
    ctx: Pick<AuthenticatedContext, 'role' | 'departments'>,
): SopDetail {
    return {
        ...summaryFromRow(row, ctx),
        content: contentFromRow(row.draft_content),
        versions: versions.map((v): SopVersionSummary => ({
            id: String(v.id),
            versionNo: Number(v.version_no),
            changeNote: v.change_note,
            createdBy: v.created_by ? String(v.created_by) : null,
            createdAt: iso(v.created_at) ?? '',
        })),
        linkedTemplates,
    };
}

// ── Request parsing ────────────────────────────────────────────────────────

export type Parsed<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const bad = (error: string, status = 400): { ok: false; status: number; error: string } => ({ ok: false, status, error });

function parseTitle(v: unknown, required: boolean): Parsed<string | undefined> {
    if (v === undefined) return required ? bad('Give the SOP a title.') : { ok: true, value: undefined };
    if (typeof v !== 'string') return bad('title must be a string.');
    const t = v.trim().slice(0, SOP_LIMITS.title);
    if (!t && required) return bad('Give the SOP a title.');
    return { ok: true, value: t || 'Untitled SOP' };
}

function parseDepartment(v: unknown): Parsed<SopDepartment | null | undefined> {
    if (v === undefined) return { ok: true, value: undefined };
    if (v === null || v === '') return { ok: true, value: null };
    if (!isSopDepartment(v)) return bad(`Unknown department "${String(v)}".`);
    return { ok: true, value: v };
}

function parseTags(v: unknown): Parsed<string[] | undefined> {
    if (v === undefined) return { ok: true, value: undefined };
    if (!Array.isArray(v)) return bad('tags must be an array of strings.');
    const tags = Array.from(new Set(v.filter((t): t is string => typeof t === 'string').map(t => t.trim().slice(0, 40)).filter(Boolean))).slice(0, SOP_LIMITS.tags);
    return { ok: true, value: tags };
}

function parseContent(v: unknown): Parsed<SopContent | undefined> {
    if (v === undefined) return { ok: true, value: undefined };
    const r = validateSopContent(v);
    if (!r.ok) return bad(r.errors.join(' '));
    return { ok: true, value: r.content };
}

function parseIdList(v: unknown): Parsed<string[] | undefined> {
    if (v === undefined) return { ok: true, value: undefined };
    if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) return bad('linkTemplateIds must be an array of ids.');
    return { ok: true, value: Array.from(new Set(v as string[])).slice(0, 50) };
}

export function parseCreate(body: unknown): Parsed<Required<Pick<CreateSopRequest, 'title'>> & Omit<CreateSopRequest, 'title'>> {
    const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const title = parseTitle(o.title, true);
    if (!title.ok) return title;
    const department = parseDepartment(o.department);
    if (!department.ok) return department;
    const tags = parseTags(o.tags);
    if (!tags.ok) return tags;
    const content = parseContent(o.content);
    if (!content.ok) return content;
    const source = o.source === 'import' || o.source === 'describe' ? o.source : 'blank';
    return { ok: true, value: { title: title.value as string, department: department.value ?? null, tags: tags.value ?? [], content: content.value, source } };
}

export function parseUpdate(body: unknown): Parsed<UpdateSopRequest> {
    const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) return bad('id is required.');
    const title = parseTitle(o.title, false);
    if (!title.ok) return title;
    const department = parseDepartment(o.department);
    if (!department.ok) return department;
    const tags = parseTags(o.tags);
    if (!tags.ok) return tags;
    const content = parseContent(o.content);
    if (!content.ok) return content;
    const linkTemplateIds = parseIdList(o.linkTemplateIds);
    if (!linkTemplateIds.ok) return linkTemplateIds;
    const value: UpdateSopRequest = { id: o.id };
    if (title.value !== undefined) value.title = title.value;
    if (department.value !== undefined) value.department = department.value;
    if (tags.value !== undefined) value.tags = tags.value;
    if (content.value !== undefined) value.content = content.value;
    if (linkTemplateIds.value !== undefined) value.linkTemplateIds = linkTemplateIds.value;
    return { ok: true, value };
}

export function parsePublish(body: unknown): Parsed<PublishSopRequest> {
    const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (typeof o.id !== 'string' || !o.id) return bad('id is required.');
    const changeNote = typeof o.changeNote === 'string' && o.changeNote.trim() ? o.changeNote.trim().slice(0, 500) : undefined;
    return { ok: true, value: { id: o.id, changeNote } };
}
