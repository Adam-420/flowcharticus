import type { ChartQueries, EditSession, EditingPort } from '../../application/inbound-ports.js';
import type { DocumentCommand, NodePatch } from '../../domain/commands.js';
import type { NodeTypeRegistry } from '../../domain/node-registry.js';
import { hasNotes, noteStyleOf, PROCESS_FIELDS, processNotesOf } from '../../domain/notes.js';
import { NODE_SIDES } from '../../domain/types.js';
import type { FlowNode, NodeSide } from '../../domain/types.js';
import { armConfirmButton, escapeHtml } from './dom-utils.js';
import { processNotesHtml } from './process-notes-view.js';

export interface SideRendererCallbacks {
  readonly onEnterNode: (nodeId: string) => void;
  readonly onOpenLinkPicker: () => void;
  readonly onFollowLink: (nodeId: string) => void;
  readonly onPaste: () => void;
}

/** What this needs of the application. */
type SideStore = Pick<
  ChartQueries,
  'getState' | 'getCurrentLayer' | 'findStep' | 'findConnection' | 'getLayerNames' | 'countBelow'
> &
  Pick<
    EditingPort,
    'dispatch' | 'beginEditSession' | 'canPaste' | 'copySelection' | 'cutSelection'
  >;

function renderSideSelect(id: string, label: string, current: NodeSide | undefined): string {
  const option = (value: string, text: string): string =>
    `<option value="${value}"${(current ?? '') === value ? ' selected' : ''}>${text}</option>`;
  const options = NODE_SIDES.map((side) =>
    option(side, side.charAt(0).toUpperCase() + side.slice(1)),
  ).join('');
  return `<label for="${id}">${label}</label><select id="${id}">${option('', 'Automatic')}${options}</select>`;
}

export class SideRenderer {
  private readonly sideEl: HTMLElement;
  private readonly store: SideStore;
  private readonly registry: NodeTypeRegistry;
  private readonly callbacks: SideRendererCallbacks;
  /** Open while a field has focus, so that Undo reverses all that was typed into it. */
  private session: EditSession | null = null;

  constructor(
    sideEl: HTMLElement,
    store: SideStore,
    callbacks: SideRendererCallbacks,
    registry: NodeTypeRegistry,
  ) {
    this.sideEl = sideEl;
    this.store = store;
    this.callbacks = callbacks;
    this.registry = registry;
    this.bindEvents();
  }

  render(): void {
    const state = this.store.getState();
    const { layer, parents } = this.store.getCurrentLayer();
    const parent = parents[parents.length - 1];
    const node =
      state.selection?.kind === 'node' ? this.store.findStep(state.selection.id) : undefined;
    const edge =
      state.selection?.kind === 'edge' ? this.store.findConnection(state.selection.id) : undefined;

    let html = '';

    if (node && state.mode === 'edit') {
      const subCounts = node.child ? this.store.countBelow(node.child) : null;
      const typeOptions = this.registry
        .list()
        .map(
          (spec) =>
            `<option value="${escapeHtml(spec.id)}"${node.type === spec.id ? ' selected' : ''}>${escapeHtml(spec.label)}</option>`,
        )
        .join('');

      html +=
        `<div class="sec"><div class="kicker">Step</div>` +
        `<label for="f-label">Name</label><textarea id="f-label" rows="2">${escapeHtml(node.label)}</textarea>` +
        `<label for="f-type">Shape</label><select id="f-type">${typeOptions}</select>` +
        `<label for="f-who">Owner or instrument</label><input id="f-who" value="${escapeHtml(node.who)}" placeholder="e.g. Analyst, HPLC-02" autocomplete="off">` +
        this.renderNoteFields(node) +
        `</div>` +
        `<div class="sec"><div class="kicker">Sub-flow</div>` +
        (subCounts
          ? `<p class="meta">${subCounts.steps} step${subCounts.steps === 1 ? '' : 's'} across ${subCounts.layers} layer${subCounts.layers === 1 ? '' : 's'} below this step.</p>` +
            `<div class="btnrow"><button type="button" class="btn primary" data-act="open">Open sub-flow</button>` +
            `<button type="button" class="btn" data-act="rm-child">Remove sub-flow</button></div>`
          : `<p class="meta">Break this step into its own flowchart.</p><button type="button" class="btn primary" data-act="open">Add sub-flow</button>`) +
        `</div>` +
        this.renderLinkSection(node) +
        `<div class="sec"><div class="kicker">Copy and move</div><div class="btnrow">` +
        `<button type="button" class="btn" data-act="copy" title="Copy this step and its sub-flow (Ctrl+C)">Copy</button>` +
        `<button type="button" class="btn" data-act="cut" title="Cut this step and its sub-flow (Ctrl+X)">Cut</button>` +
        this.renderPasteButton() +
        `</div></div>` +
        `<div class="sec"><button type="button" class="btn danger" data-act="del-node">Delete step</button></div>`;
    } else if (node) {
      const spec = this.registry.get(node.type);
      const linkNames = node.link ? this.store.getLayerNames(node.link) : null;
      html +=
        `<div class="sec"><div class="kicker">${escapeHtml(spec.label)}</div>` +
        `<h2 class="big">${escapeHtml(node.label || 'Untitled')}</h2>` +
        (node.who ? `<p class="who-line">${escapeHtml(node.who)}</p>` : '') +
        (this.renderNotes(node) || `<p class="meta">No notes on this step.</p>`) +
        (node.child
          ? `<button type="button" class="btn primary" data-act="open">Open sub-flow (${node.child.nodes.length} steps)</button>`
          : '') +
        (linkNames
          ? `<button type="button" class="btn" data-act="link-go">\u2197 Go to linked layer</button>`
          : '') +
        `</div>`;
    } else if (edge && state.mode === 'edit') {
      const fromNode = this.store.findStep(edge.from);
      const toNode = this.store.findStep(edge.to);
      html +=
        `<div class="sec"><div class="kicker">Connection</div>` +
        `<p class="meta">${escapeHtml(fromNode?.label || 'Untitled')} \u2192 ${escapeHtml(toNode?.label || 'Untitled')}</p>` +
        `<label for="e-label">Label</label><input id="e-label" value="${escapeHtml(edge.label)}" placeholder="e.g. Yes, No, Retest" autocomplete="off">` +
        renderSideSelect('e-from-side', 'Leaves from', edge.fromSide) +
        renderSideSelect('e-to-side', 'Arrives at', edge.toSide) +
        `<p class="meta">Drag the two round handles on the canvas to curve the arrow, or double-click one to straighten it.</p>` +
        `<div class="btnrow"><button type="button" class="btn" data-act="reset-curve"${edge.curve ? '' : ' disabled'}>Reset curve</button>` +
        `<button type="button" class="btn" data-act="flip">Reverse direction</button>` +
        `<button type="button" class="btn danger" data-act="del-edge">Delete</button></div></div>`;
    } else {
      const deepCounts = this.store.countBelow(layer);
      html +=
        `<div class="sec"><div class="kicker">${parent ? 'About this layer' : 'This chart'}</div>` +
        `<h2 class="big">${escapeHtml(parent ? parent.label || 'Untitled' : state.doc.title)}</h2>` +
        (parent?.who ? `<p class="who-line">${escapeHtml(parent.who)}</p>` : '') +
        (parent ? this.renderNotes(parent) : '') +
        `<div class="stat"><div><b>${layer.nodes.length}</b><span>steps here</span></div>` +
        `<div><b>${deepCounts.layers - 1}</b><span>layers below</span></div></div></div>`;

      if (state.mode === 'edit') {
        if (this.store.canPaste()) {
          html += `<div class="sec">${this.renderPasteButton()}</div>`;
        }
        html +=
          `<div class="sec"><div class="kicker">How to</div><ul class="guide">` +
          `<li><b>Add a step</b> with the buttons under the canvas, or double-click empty space.</li>` +
          `<li><b>Connect steps</b> by dragging a dot on any side of a step onto another step. Release on empty space to create a new step.</li>` +
          `<li><b>Shape an arrow</b> by selecting it: drag its round handles to curve it (double-click one to straighten it), or choose which sides it joins.</li>` +
          `<li><b>Go a layer deeper</b> by double-clicking a step, or choose Add sub-flow. Steps with a sub-flow show a \u25b8 badge and a stacked outline.</li>` +
          `<li><b>Edit details</b> by selecting a step or a connection.</li>` +
          `<li><b>Nest a step</b> by dragging it onto another step and releasing. It moves into that step&rsquo;s sub-flow (connections to it are removed; Undo restores them).</li>` +
          `<li><b>Copy or move a step</b>, with everything under it: select it, press Ctrl+C or Ctrl+X, go to any layer and press Ctrl+V.</li>` +
          `<li><b>Link a step</b> to any other layer from the sidebar. Its \u2197 badge then jumps there; Back (or Alt+\u2190) returns.</li>` +
          `<li><b>Notes:</b> steps with notes show an <b>i</b> badge, or a box with arrows for process model notes. Hover it to preview, click to pin (then drag the card wherever you like), click again to close. Several can be open at once.</li>` +
          `<li><b>Keys:</b> Delete removes the selection, Esc goes up a layer, Ctrl+Z undoes, [ and ] hide or show the side panels.</li></ul></div>`;
      } else {
        html +=
          `<div class="sec"><p class="meta">Click a step for details. Hover or click a step&rsquo;s notes badge (<b>i</b>, or a box with arrows) to read its notes. Click a \u2197 badge to jump to the layer it links to; Back or Alt+\u2190 returns. Click a \u25b8 badge, or double-click a step, to open the flowchart inside it. Esc goes back up.</p>` +
          `<p class="meta"><b>Keys:</b> arrows move between steps, Enter opens a sub-flow, Backspace goes up, Space shows notes, L follows a link and F fits the chart.</p></div>`;
      }
    }

    this.sideEl.innerHTML = html;
  }

  private renderNotes(node: FlowNode): string {
    if (!hasNotes(node)) return '';
    return noteStyleOf(node) === 'process'
      ? processNotesHtml(node)
      : `<p class="note">${escapeHtml(node.note)}</p>`;
  }

  private renderNoteFields(node: FlowNode): string {
    const style = noteStyleOf(node);
    const choice = (value: string, label: string): string =>
      `<button type="button" data-note-style="${value}" aria-pressed="${style === value}">${label}</button>`;
    const toggle =
      `<label id="note-style-label">Note style</label>` +
      `<div class="seg" role="group" aria-labelledby="note-style-label">` +
      choice('info', 'Information only') +
      choice('process', 'Process model') +
      `</div>`;

    if (style === 'info') {
      return (
        toggle +
        `<label for="f-note">Notes</label><textarea id="f-note" rows="4" placeholder="What happens here and why it matters">${escapeHtml(node.note)}</textarea>`
      );
    }
    const notes = processNotesOf(node);
    return (
      toggle +
      PROCESS_FIELDS.map(
        ({ key, label }) =>
          `<label for="f-${key}">${label}</label><textarea id="f-${key}" data-process="${key}" rows="2">${escapeHtml(notes[key])}</textarea>`,
      ).join('')
    );
  }

  private renderPasteButton(): string {
    const disabled = this.store.canPaste() ? '' : ' disabled';
    return `<button type="button" class="btn" data-act="paste" title="Paste onto this layer (Ctrl+V)"${disabled}>Paste</button>`;
  }

  private renderLinkSection(node: FlowNode): string {
    const header = `<div class="sec"><div class="kicker">Link to another layer</div>`;
    if (!node.link) {
      return (
        `${header}<p class="meta">Adds a \u2197 badge to this step. Clicking the badge jumps to a layer elsewhere in the chart.</p>` +
        `<button type="button" class="btn primary" data-act="link-pick">Choose layer\u2026</button></div>`
      );
    }
    const names = this.store.getLayerNames(node.link);
    const statusHtml = names
      ? `<p class="meta">${escapeHtml(names.join(' \u203a '))}</p>`
      : `<p class="err">The linked layer no longer exists.</p>`;
    return (
      `${header}${statusHtml}<div class="btnrow">` +
      (names ? `<button type="button" class="btn" data-act="link-go">Go there</button>` : '') +
      `<button type="button" class="btn" data-act="link-pick">Change\u2026</button>` +
      `<button type="button" class="btn" data-act="link-rm">Remove link</button></div></div>`
    );
  }

  /** The change a step's text field stands for. */
  private patchFrom(field: HTMLInputElement | HTMLTextAreaElement): NodePatch | null {
    if (field.id === 'f-label') return { label: field.value };
    if (field.id === 'f-who') return { who: field.value };
    if (field.dataset.process) return { process: { [field.dataset.process]: field.value } };
    if (field.id === 'f-note') return { note: field.value };
    return null;
  }

  private endSession(): void {
    this.session?.end();
    this.session = null;
  }

  private applyEdit(command: DocumentCommand): void {
    this.session ??= this.store.beginEditSession();
    this.session.apply(command);
  }

  private bindEvents(): void {
    this.sideEl.addEventListener('focusin', (event) => {
      if ((event.target as Element | null)?.matches('input,textarea,select')) {
        this.endSession();
        this.session = this.store.beginEditSession();
      }
    });

    this.sideEl.addEventListener('focusout', (event) => {
      if ((event.target as Element | null)?.matches('input,textarea,select')) {
        this.endSession();
      }
    });

    this.sideEl.addEventListener('input', (event) => {
      const target = event.target as HTMLInputElement | HTMLTextAreaElement | null;
      if (!target) return;
      const state = this.store.getState();

      if (state.selection?.kind === 'node') {
        const patch = this.patchFrom(target);
        if (patch) {
          this.applyEdit({
            type: 'UPDATE_NODE',
            path: state.path,
            nodeId: state.selection.id,
            patch,
          });
        }
      } else if (state.selection?.kind === 'edge' && target.id === 'e-label') {
        this.applyEdit({
          type: 'UPDATE_EDGE',
          path: state.path,
          edgeId: state.selection.id,
          label: target.value,
        });
      }
    });

    this.sideEl.addEventListener('change', (event) => {
      const target = event.target as HTMLSelectElement | null;
      if (!target) return;
      const state = this.store.getState();
      if (state.selection?.kind === 'edge') {
        const end =
          target.id === 'e-from-side' ? 'fromSide' : target.id === 'e-to-side' ? 'toSide' : null;
        if (!end) return;
        this.applyEdit({
          type: 'SHAPE_EDGE',
          path: state.path,
          edgeId: state.selection.id,
          [end]: NODE_SIDES.find((side) => side === target.value) ?? null,
        });
        return;
      }
      if (target.id !== 'f-type') return;
      if (state.selection?.kind !== 'node') return;
      this.applyEdit({
        type: 'UPDATE_NODE',
        path: state.path,
        nodeId: state.selection.id,
        patch: { type: target.value },
      });
    });

    this.sideEl.addEventListener('click', (event) => {
      const choice = (event.target as Element | null)?.closest<HTMLElement>('[data-note-style]');
      const { selection, path } = this.store.getState();
      if (choice && selection?.kind === 'node') {
        const noteStyle = choice.dataset.noteStyle === 'process' ? 'process' : 'info';
        this.store.dispatch({
          type: 'UPDATE_NODE',
          path,
          nodeId: selection.id,
          patch: { noteStyle },
        });
        return;
      }

      const button = (event.target as Element | null)?.closest<HTMLElement>('[data-act]');
      if (!button?.dataset.act) return;
      const state = this.store.getState();
      const act = button.dataset.act;

      if (act === 'open' && state.selection?.kind === 'node') {
        this.callbacks.onEnterNode(state.selection.id);
      } else if (act === 'rm-child' && state.selection?.kind === 'node') {
        if (!armConfirmButton(button)) return;
        this.store.dispatch({
          type: 'REMOVE_SUBFLOW',
          path: state.path,
          nodeId: state.selection.id,
        });
      } else if (act === 'copy') {
        this.store.copySelection();
      } else if (act === 'cut') {
        this.store.cutSelection();
      } else if (act === 'paste') {
        this.callbacks.onPaste();
      } else if (act === 'link-pick') {
        this.callbacks.onOpenLinkPicker();
      } else if (act === 'link-go' && state.selection?.kind === 'node') {
        this.callbacks.onFollowLink(state.selection.id);
      } else if (act === 'link-rm' && state.selection?.kind === 'node') {
        this.store.dispatch({ type: 'REMOVE_LINK', path: state.path, nodeId: state.selection.id });
      } else if ((act === 'del-node' || act === 'del-edge') && state.selection) {
        this.store.dispatch({
          type: 'DELETE_SELECTION',
          path: state.path,
          selection: state.selection,
        });
      } else if (act === 'reset-curve' && state.selection?.kind === 'edge') {
        this.store.dispatch({
          type: 'SHAPE_EDGE',
          path: state.path,
          edgeId: state.selection.id,
          curve: null,
        });
      } else if (act === 'flip' && state.selection?.kind === 'edge') {
        this.store.dispatch({ type: 'FLIP_EDGE', path: state.path, edgeId: state.selection.id });
      }
    });
  }
}
