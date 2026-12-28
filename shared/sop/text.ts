/**
 * Plain-text rendering of an SOP: what "Tidy up with AI" sends back to the
 * model, and a fallback for copy / print.
 */

import { CALLOUT_TONE_LABELS, CHECK_IN_LABELS, CULTIVATION_PHASE_LABELS, type SopContent, type StepDetails } from './schema';

function detailLine(d: StepDetails | undefined): string {
  if (!d) return '';
  const parts: string[] = [];
  if (d.estMinutes) parts.push(`time: ${d.estMinutes} min`);
  if (d.elapsedMinutes) parts.push(`wait: ${d.elapsedMinutes} min`);
  if (d.role) parts.push(`who: ${d.role}`);
  if (d.equipment?.length) parts.push(`equipment: ${d.equipment.join(', ')}`);
  if (d.supplies?.length) parts.push(`supplies: ${d.supplies.join(', ')}`);
  if (d.ppe?.length) parts.push(`PPE: ${d.ppe.join(', ')}`);
  if (d.checkIn) parts.push(`check-in: ${CHECK_IN_LABELS[d.checkIn]}`);
  if (d.critical) parts.push('critical: cannot be skipped');
  if (d.cultivation) parts.push(`timing: ${CULTIVATION_PHASE_LABELS[d.cultivation.phase]} week ${d.cultivation.week}${d.cultivation.day ? ` day ${d.cultivation.day}` : ''}`);
  if (d.extraction) parts.push(`material: ${d.extraction.inputType ?? '?'} → ${d.extraction.outputType ?? '?'}${d.extraction.yieldPct != null ? ` (${d.extraction.yieldPct}%)` : ''}`);
  return parts.length ? `   [${parts.join('; ')}]` : '';
}

export function sopToPlainText(title: string, content: SopContent): string {
  const lines: string[] = [title.trim() || 'Untitled SOP', ''];
  if (content.summary) lines.push(content.summary, '');
  let step = 0;
  for (const section of content.sections) {
    lines.push(`## ${section.title}`);
    for (const b of section.blocks) {
      switch (b.type) {
        case 'step':
          step += 1;
          lines.push(`${step}. ${b.title}`);
          if (b.instructions) lines.push(`   ${b.instructions.replace(/\n/g, '\n   ')}`);
          { const d = detailLine(b.details); if (d) lines.push(d); }
          break;
        case 'text':
          lines.push(b.text);
          break;
        case 'callout':
          lines.push(`${CALLOUT_TONE_LABELS[b.tone].toUpperCase()}: ${b.text}`);
          break;
        case 'checklist':
          if (b.title) lines.push(b.title);
          for (const item of b.items) lines.push(`- [ ] ${item.text}`);
          break;
      }
    }
    lines.push('');
  }
  return lines.join('\n').trim() + '\n';
}
