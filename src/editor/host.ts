import { EditorState, Prec, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { BufferStore, type ApplyResult } from './buffers';

/** One active view; switching reuses each buffer's state/selection. Never enables CM history. */
export class EditorHost {
  readonly view: EditorView;
  private id: string;
  private endingComposition: ReturnType<typeof setTimeout> | undefined;
  private configured = new Set<string>();
  constructor(private store: BufferStore, documentId: string, parent: HTMLElement, private notify: (result: ApplyResult) => void = () => {}) {
    this.id = documentId;
    this.view = new EditorView({ parent, state: store.get(documentId).state, dispatchTransactions: transactions => {
      for (const transaction of transactions) {
        const result = store.accept(this.id, transaction);
        if (result.accepted) this.view.update([transaction]);
        if (!store.composing) this.notify(result);
      }
    } });
    this.configure();
  }
  extensions(): Extension[] {
    return [lineNumbers(), drawSelection(), EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto', fontFamily: 'monospace', lineHeight: '1.6' }, '.cm-content': { padding: '16px' } }),
      Prec.highest(keymap.of([{ key: 'Mod-z', run: () => this.history(false) }, { key: 'Mod-Shift-z', run: () => this.history(true) }])),
      keymap.of([...defaultKeymap, indentWithTab, ...searchKeymap]),
      EditorView.domEventHandlers({
        compositionstart: () => { clearTimeout(this.endingComposition); this.store.beginComposition(this.id); return false; },
        compositionend: () => { this.endingComposition = setTimeout(() => this.finishComposition(), 0); return false; },
        beforeinput: event => { if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') { this.history(event.inputType === 'historyRedo'); event.preventDefault(); return true; } return false; },
      })];
  }
  configure(): void {
    if (this.configured.has(this.id)) return;
    // Public reconfigure is a one-time setup; never called during composition.
    this.view.dispatch({ effects: importReconfigure(this.extensions()) });
    this.configured.add(this.id);
  }
  private finishComposition(): void {
    if (!this.store.composing) return;
    const result = this.store.endComposition(this.id);
    if (this.view.state !== this.store.get(this.id).state) this.view.setState(this.store.get(this.id).state);
    this.notify(result);
  }
  private history(redo: boolean): boolean {
    const result = redo ? this.store.redo(this.id) : this.store.undo(this.id);
    if (result.accepted && result.transaction) this.view.update([result.transaction]);
    this.notify(result); return true;
  }
  switchDocument(id: string): boolean {
    if (this.store.composing) return false;
    this.id = id; this.view.setState(this.store.get(id).state); this.configure(); return true;
  }
  refresh(): void { if (!this.store.composing) this.view.setState(this.store.get(this.id).state); }
  destroy(): void { clearTimeout(this.endingComposition); this.finishComposition(); this.view.destroy(); }
}
import { StateEffect } from '@codemirror/state';
function importReconfigure(extensions: Extension[]) { return StateEffect.appendConfig.of(extensions); }

export function readonlyExtensions(): Extension[] { return [EditorState.readOnly.of(true), EditorView.editable.of(false)]; }
