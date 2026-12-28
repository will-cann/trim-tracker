/**
 * SOP contract: content normalisation, publish rules, access rules, text round-trip.
 *   npx vitest run shared/sop/__tests__/schema.test.ts
 */
import { describe, it, expect } from 'vitest';
import {
  SOP_DEPARTMENTS, SOP_LIMITS, detailFieldsFor, emptySopContent, newBlock, newSection, publishProblems, totalEstMinutes, validateSopContent,
  type SopContent, type StepBlock,
} from '../schema';
import { canCreateSop, canEditSop, editableDepartments } from '../access';
import { sopToPlainText } from '../text';

const doc = (over: Partial<SopContent> = {}): SopContent => ({ version: 1, sections: [], ...over });

describe('validateSopContent', () => {
  it('accepts an empty document and the builder default', () => {
    expect(validateSopContent({ version: 1, sections: [] }).ok).toBe(true);
    const r = validateSopContent(emptySopContent());
    expect(r.ok && r.content.sections.map(s => s.kind)).toEqual(['purpose', 'procedure']);
  });

  it('rejects non-objects and missing sections', () => {
    expect(validateSopContent(null).ok).toBe(false);
    expect(validateSopContent('nope').ok).toBe(false);
    expect(validateSopContent({ version: 1 }).ok).toBe(false);
  });

  it('normalises loose AI output: aliases, unknown kinds, missing ids, clipping', () => {
    const r = validateSopContent({
      sections: [
        { kind: 'weird', title: 'Intro', blocks: [{ type: 'text', text: 'hello' }] },
        {
          kind: 'procedure',
          blocks: [
            { type: 'step', name: 'Weigh it', description: 'On the bench scale', details: { estMinutes: '15', ppe: 'gloves', critical: true } },
            { type: 'video', url: 'x' },
            { type: 'callout', tone: 'shout', text: 'Careful' },
            { type: 'checklist', items: ['a', { text: 'b' }, 7] },
            { type: 'step', title: 'x'.repeat(SOP_LIMITS.blockTitle + 50) },
          ],
        },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [intro, proc] = r.content.sections;
    expect(intro.kind).toBe('custom');
    expect(intro.id).toBeTruthy();
    expect(proc.title).toBe('Procedure');
    const types = proc.blocks.map(b => b.type);
    expect(types).toEqual(['step', 'callout', 'checklist', 'step']);
    const step = proc.blocks[0] as StepBlock;
    expect(step.title).toBe('Weigh it');
    expect(step.instructions).toBe('On the bench scale');
    expect(step.details).toMatchObject({ estMinutes: 15, ppe: ['gloves'], critical: true });
    expect((proc.blocks[1] as { tone: string }).tone).toBe('tip');
    expect((proc.blocks[2] as { items: { text: string }[] }).items.map(i => i.text)).toEqual(['a', 'b', '7']);
    expect((proc.blocks[3] as StepBlock).title).toHaveLength(SOP_LIMITS.blockTitle);
  });

  it('dedupes ids so dnd-kit never sees two identical keys', () => {
    const r = validateSopContent({
      sections: [
        { id: 's', kind: 'procedure', blocks: [{ id: 'b', type: 'step', title: 'one' }, { id: 'b', type: 'step', title: 'two' }] },
        { id: 's', kind: 'custom', blocks: [] },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ids = [...r.content.sections.map(s => s.id), ...r.content.sections.flatMap(s => s.blocks.map(b => b.id))];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('caps the number of sections and blocks', () => {
    const many = Array.from({ length: SOP_LIMITS.sections + 5 }, () => ({ kind: 'custom', blocks: [] }));
    const r = validateSopContent({ sections: many });
    expect(r.ok && r.content.sections.length).toBe(SOP_LIMITS.sections);
  });
});

describe('publishProblems', () => {
  it('needs a title, a purpose and one titled step — nothing more', () => {
    expect(publishProblems('', doc())).toEqual([
      'Give the SOP a title.',
      'Write a sentence under Purpose.',
      'Add at least one step with a title.',
    ]);
    const purpose = newSection('purpose');
    purpose.blocks.push({ ...newBlock('text'), text: 'Why we do this' } as never);
    const proc = newSection('procedure');
    proc.blocks.push({ ...newBlock('step'), title: 'Do the thing' } as never);
    expect(publishProblems('Trim room sanitation', doc({ sections: [purpose, proc] }))).toEqual([]);
  });

  it('an untitled step does not count', () => {
    const purpose = newSection('purpose');
    purpose.blocks.push({ ...newBlock('text'), text: 'Why' } as never);
    const proc = newSection('procedure');
    proc.blocks.push(newBlock('step'));
    expect(publishProblems('T', doc({ sections: [purpose, proc] }))).toEqual(['Add at least one step with a title.']);
  });
});

describe('detail packs and totals', () => {
  it('shows cultivation fields only to cultivation, extraction fields to extraction and lab', () => {
    const keys = (d: Parameters<typeof detailFieldsFor>[0]) => detailFieldsFor(d).map(f => f.key);
    expect(keys('cultivation')).toContain('cultivation');
    expect(keys('cultivation')).not.toContain('extraction');
    expect(keys('extraction')).toContain('extraction');
    expect(keys('lab')).toContain('extraction');
    expect(keys('trim')).not.toContain('cultivation');
    expect(keys(null)).not.toContain('cultivation');
    expect(keys(null)).toContain('estMinutes');
  });

  it('sums estimated minutes across sections', () => {
    const a = newSection('procedure');
    a.blocks.push({ ...newBlock('step'), title: 'a', details: { estMinutes: 10 } } as never, { ...newBlock('step'), title: 'b', details: { estMinutes: 5 } } as never);
    const b = newSection('custom');
    b.blocks.push({ ...newBlock('step'), title: 'c', details: { estMinutes: 7 } } as never);
    expect(totalEstMinutes(doc({ sections: [a, b] }))).toBe(22);
  });
});

describe('access', () => {
  it('directors and admins do everything, including company-wide', () => {
    expect(canCreateSop('director', [])).toBe(true);
    expect(canEditSop('admin', [], null)).toBe(true);
    expect(canEditSop('director', [], 'lab')).toBe(true);
    expect(editableDepartments('director', [], SOP_DEPARTMENTS)).toEqual([null, ...SOP_DEPARTMENTS]);
  });

  it('department managers stay inside their departments and cannot go company-wide', () => {
    expect(canCreateSop('department_manager', ['trim'])).toBe(true);
    expect(canCreateSop('department_manager', [])).toBe(false);
    expect(canEditSop('department_manager', ['trim'], 'trim')).toBe(true);
    expect(canEditSop('department_manager', ['trim'], 'extraction')).toBe(false);
    expect(canEditSop('department_manager', ['trim'], null)).toBe(false);
    expect(editableDepartments('department_manager', ['trim', 'lab'], SOP_DEPARTMENTS)).toEqual(['trim', 'lab']);
  });

  it('technicians and unknown roles read only', () => {
    expect(canCreateSop('technician', ['trim'])).toBe(false);
    expect(canEditSop('technician', ['trim'], 'trim')).toBe(false);
    expect(canEditSop(undefined, ['trim'], 'trim')).toBe(false);
    expect(editableDepartments('technician', ['trim'], SOP_DEPARTMENTS)).toEqual([]);
  });
});

describe('sopToPlainText', () => {
  it('renders sections, numbered steps, details and checklists', () => {
    const purpose = newSection('purpose');
    purpose.blocks.push({ ...newBlock('text'), text: 'Keep the room clean.' } as never);
    const proc = newSection('procedure');
    proc.blocks.push(
      { ...newBlock('step'), title: 'Clear the benches', instructions: 'Bin all plant waste.', details: { estMinutes: 10, ppe: ['gloves'] } } as never,
      { ...newBlock('callout'), tone: 'safety', text: 'Wear goggles.' } as never,
      { ...newBlock('checklist'), title: 'Supplies', items: [{ id: 'i1', text: 'Iso' }, { id: 'i2', text: 'Rags' }] } as never,
    );
    const text = sopToPlainText('Trim room sanitation', doc({ summary: 'Daily.', sections: [purpose, proc] }));
    expect(text.startsWith('Trim room sanitation')).toBe(true);
    expect(text).toContain('## Purpose');
    expect(text).toContain('1. Clear the benches');
    expect(text).toContain('Bin all plant waste.');
    expect(text).toMatch(/10 ?min/);
    expect(text).toContain('Wear goggles.');
    expect(text).toContain('[ ] Iso');
  });
});
