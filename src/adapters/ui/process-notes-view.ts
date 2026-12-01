import { PROCESS_FIELDS, processNotesOf } from '../../domain/notes.js';
import type { FlowNode } from '../../domain/types.js';
import { escapeHtml } from './dom-utils.js';

const EMPTY = '\u2014';

/** The four headings and their text. An empty one shows a dash, so gaps stand out. */
export function processNotesHtml(node: FlowNode): string {
  const notes = processNotesOf(node);
  const items = PROCESS_FIELDS.map(
    ({ key, label }) => `<dt>${label}</dt><dd>${escapeHtml(notes[key].trim() || EMPTY)}</dd>`,
  ).join('');
  return `<dl class="process-notes">${items}</dl>`;
}

export function createProcessSections(node: FlowNode): Element {
  const holder = document.createElement('div');
  holder.innerHTML = processNotesHtml(node);
  return holder.firstElementChild!;
}
