import { Compartment, EditorState, Prec, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { BufferStore, type ApplyResult, type BufferHandle } from './buffers';
import { executeBaseCommand, type BaseCommand } from './base-commands';
import { SourceEditorViewport } from './source-viewport';
import { appTheme } from '../settings/environment';
import { EditorThemeBinding } from '../settings/editor-theme';
import { appI18n } from '../i18n/app';

const binding = new Compartment();
const owners = new WeakMap<BufferStore, EditorHost>();
const presentations = new WeakMap<Readonly<BufferHandle>, { scroll?: ReturnType<EditorView['scrollSnapshot']>; wrap: boolean }>();
// Mounted style modules live for the document, so reuse the fixed layout rules.
const sourceEditorLayout = [
  EditorView.theme({
    // Keep the scrollbar at the pane edge; inset the sticky gutter and text inside it.
    '.cm-scroller': { scrollbarGutter: 'stable' },
    '.cm-gutters': { paddingInlineStart: '8px' },
    '.cm-line': { paddingInlineEnd: 'var(--qf-editor-inset)' },
    '.cm-content': { padding: 'var(--rw-source-start, var(--qf-editor-inset)) 0 var(--qf-editor-inset)' },
  }),
  EditorView.scrollMargins.of(view => ({ top: view.documentPadding.top })),
];
export interface EditorOptions { wrap?: boolean }

/** One active view. Per-buffer state keeps its original language/extensions and history. */
export class EditorHost {
  readonly sourceViewport = new SourceEditorViewport();
  private activeView?: EditorView;
  private id?: string;
  private endingComposition: ReturnType<typeof setTimeout> | undefined;
  private release?: () => void;
  private unsubscribe?: () => void;
  private dispatching = false;
  private syncing = false;
  private themeBinding?: EditorThemeBinding;
  private untheme?: () => void;
  constructor(private store: BufferStore, documentId?: string, parent?: HTMLElement, private notify: (result: ApplyResult) => void = () => {}) {
    if (documentId && parent) this.mount(parent, documentId);
  }
  get view(): EditorView { if (!this.activeView) throw new Error('EDITOR_UNMOUNTED'); return this.activeView; }
  get documentId(): string | undefined { return this.id; }
  get mounted(): boolean { return !!this.activeView; }
  private presentation() {
    const r = this.store.get(this.id!); let value = presentations.get(r);
    if (!value) { value = { wrap: r.kind === 'markdown' || r.kind === 'text' }; presentations.set(r, value); } return value;
  }
  mount(parent: HTMLElement, documentId: string, options: EditorOptions = {}): boolean {
    if (this.mounted || owners.has(this.store)) return false;
    const state = this.store.get(documentId).state;
    if (this.store.isComposing(documentId)) return false;
    this.id = documentId; this.release = this.store.retain(documentId); owners.set(this.store, this);
    if (options.wrap !== undefined) this.presentation().wrap = this.store.get(documentId).kind !== 'html' && options.wrap;
    this.activeView = new EditorView({ parent, state, dispatchTransactions: transactions => {
      this.dispatching = true;
      try {
        for (const transaction of transactions) {
          const result = this.store.accept(this.id!, transaction);
          if (result.accepted) this.view.update([transaction]);
          if (!this.syncing && !this.store.isComposing(this.id!)) this.notify(result);
        }
      } finally { this.dispatching = false; }
    } });
    this.themeBinding = new EditorThemeBinding(this.view, () => this.store.isComposing(this.id!));
    this.untheme = appTheme.subscribe(theme => this.themeBinding?.set(theme.effective));
    this.unsubscribe = this.store.subscribe(event => {
      if (event.documentId !== this.id || this.dispatching || this.syncing) return;
      if (event.type === 'close') { this.unmount(); return; }
      if (event.type === 'writable' || event.type === 'replace' ||
          event.type === 'save' && this.view.state.facet(EditorState.readOnly) !== this.readOnly()) this.configure();
      this.refresh();
    });
    this.sourceViewport.attach(this.view); this.configure(); this.restoreScroll(); return true;
  }
  private readOnly(): boolean { return !this.store.get(this.id!).writable || this.store.isReplacing(this.id!); }
  extensions(): Extension[] {
    const readonly = this.readOnly();
    return [lineNumbers(), drawSelection(), EditorView.updateListener.of(update => { if (update.docChanged || update.geometryChanged) this.sourceViewport.layout(); }), sourceEditorLayout,
      EditorState.readOnly.of(readonly), EditorView.editable.of(!readonly), this.presentation().wrap ? EditorView.lineWrapping : [],
      Prec.highest(keymap.of([{ key: 'Mod-z', run: () => this.undo() }, { key: 'Mod-Shift-z', run: () => this.redo() }, { key: 'Mod-y', run: () => this.redo() }])),
      keymap.of([...defaultKeymap, indentWithTab, ...searchKeymap]),
      EditorView.domEventHandlers({
        compositionstart: () => { if (this.store.mutationsFrozen || this.store.isReplacing(this.id!)) return true; clearTimeout(this.endingComposition); this.store.beginComposition(this.id!); appI18n.setComposing(true); return false; },
        compositionend: () => { this.endingComposition = setTimeout(() => this.finishComposition(), 0); return false; },
        beforeinput: event => { if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') { this.history(event.inputType === 'historyRedo'); event.preventDefault(); return true; } return false; },
      })];
  }
  configure(): void {
    if (!this.mounted || this.store.isComposing(this.id!)) return;
    this.syncing = true;
    try {
      const state = this.store.get(this.id!).state;
      if (this.view.state !== state) this.view.setState(state);
      this.view.dispatch({ effects: binding.get(state) === undefined ? importAppend(binding.of(this.extensions())) : binding.reconfigure(this.extensions()) });
      // Reload replaces the entire state, including its theme compartment.
      this.themeBinding?.set(appTheme.snapshot().effective);
    } finally { this.syncing = false; }
  }
  setWrap(wrap: boolean): boolean {
    if (!this.mounted || this.store.isComposing(this.id!)) return false;
    const presentation = this.presentation(), effective = this.store.get(this.id!).kind !== 'html' && wrap;
    if (presentation.wrap === effective && this.view.state === this.store.get(this.id!).state && binding.get(this.view.state) !== undefined) return true;
    this.saveScroll(); presentation.wrap = effective; this.configure(); this.restoreScroll(); return true;
  }
  private finishComposition(): void {
    this.endingComposition = undefined;
    if (!this.mounted || !this.store.isComposing(this.id!)) return;
    this.dispatching = true;
    let result: ApplyResult;
    try { result = this.store.endComposition(this.id!); }
    finally { this.dispatching = false; }
    if (this.view.state !== this.store.get(this.id!).state) this.view.setState(this.store.get(this.id!).state);
    this.themeBinding?.compositionEnded(); appI18n.setComposing(false);
    this.notify(result);
  }
  undo(): boolean { return this.history(false); }
  redo(): boolean { return this.history(true); }
  private history(redo: boolean): boolean {
    if (!this.mounted) return false;
    const result = redo ? this.store.redo(this.id!) : this.store.undo(this.id!);
    this.notify(result); return true;
  }
  execute(command: BaseCommand): ApplyResult {
    if (!this.mounted) return { accepted: false, reason: 'EDITOR_UNMOUNTED' };
    const result = executeBaseCommand(this.store, this.id!, command); this.notify(result); return result;
  }
  private saveScroll(): void {
    if (!this.mounted || !this.store.has(this.id!)) return;
    this.presentation().scroll = this.view.scrollSnapshot();
  }
  private restoreScroll(): void {
    this.syncing = true;
    try { this.view.dispatch({ effects: this.presentation().scroll ?? EditorView.scrollIntoView(0, { y: 'start', x: 'start', yMargin: 0, xMargin: 0 }) }); }
    finally { this.syncing = false; }
  }
  private unbind(): void {
    if (!this.store.has(this.id!)) return;
    this.saveScroll(); this.syncing = true;
    try { this.view.dispatch({ effects: binding.reconfigure([]) }); } finally { this.syncing = false; }
  }
  switchDocument(id: string): boolean {
    if (!this.mounted || this.store.isComposing(this.id!) || this.store.isComposing(id)) return false;
    if (id === this.id) return true;
    const next = this.store.get(id).state;
    this.unbind(); this.release?.(); this.id = id; this.release = this.store.retain(id);
    this.view.setState(next); this.configure(); this.restoreScroll(); this.sourceViewport.layout(); return true;
  }
  refresh(): void {
    if (!this.mounted || this.store.isComposing(this.id!)) return;
    if (this.view.state !== this.store.get(this.id!).state) {
      const { scrollTop, scrollLeft } = this.view.scrollDOM;
      this.view.setState(this.store.get(this.id!).state); this.view.scrollDOM.scrollTop = scrollTop; this.view.scrollDOM.scrollLeft = scrollLeft;
    }
  }
  unmount(): boolean {
    if (!this.mounted) return true;
    if (this.store.has(this.id!) && this.store.isComposing(this.id!)) return false;
    clearTimeout(this.endingComposition); this.unbind(); this.unsubscribe?.(); this.release?.();
    this.untheme?.(); this.untheme = undefined; this.themeBinding = undefined; appI18n.setComposing(false);
    this.sourceViewport.attach(); this.view.destroy(); this.activeView = undefined; this.id = undefined; owners.delete(this.store); return true;
  }
  destroy(): boolean { return this.unmount(); }
}
import { StateEffect } from '@codemirror/state';
function importAppend(extension: Extension) { return StateEffect.appendConfig.of(extension); }
export function readonlyExtensions(): Extension[] { return [EditorState.readOnly.of(true), EditorView.editable.of(false)]; }
