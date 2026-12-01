import type { FlowNode, NoteStyle, ProcessNotes } from './types.js';

/** The headings of a process model note, in the order they are shown. */
export const PROCESS_FIELDS: readonly {
  readonly key: keyof ProcessNotes;
  readonly label: string;
}[] = [
  { key: 'inputs', label: 'Inputs' },
  { key: 'outputs', label: 'Outputs' },
  { key: 'resources', label: 'Resources' },
  { key: 'controls', label: 'Controls' },
];

export const EMPTY_PROCESS_NOTES: ProcessNotes = {
  inputs: '',
  outputs: '',
  resources: '',
  controls: '',
};

export function noteStyleOf(node: FlowNode): NoteStyle {
  return node.noteStyle ?? 'info';
}

export function processNotesOf(node: FlowNode): ProcessNotes {
  return node.process ?? EMPTY_PROCESS_NOTES;
}

/** Whether the step has anything to show in its selected note style. */
export function hasNotes(node: FlowNode): boolean {
  if (noteStyleOf(node) === 'info') return node.note.trim().length > 0;
  const process = processNotesOf(node);
  return PROCESS_FIELDS.some(({ key }) => process[key].trim().length > 0);
}

/**
 * Sets the note style and process notes. Both are left off a step that does not use them, and the
 * text of the style not in use is kept.
 */
export function withNotes(node: FlowNode, style: NoteStyle, process: ProcessNotes): FlowNode {
  const rest: { -readonly [Key in keyof FlowNode]: FlowNode[Key] } = { ...node };
  delete rest.noteStyle;
  delete rest.process;
  return {
    ...rest,
    ...(style === 'process' ? { noteStyle: style } : {}),
    ...(PROCESS_FIELDS.some(({ key }) => process[key] !== '') ? { process } : {}),
  };
}
