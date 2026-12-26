import { appI18n, uiText, messageRef, type MessageRef } from '../i18n/app';
import { bindPopupChrome } from '../i18n/dom';
import { Compartment, StateEffect } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { BufferStore } from '../editor/buffers';
import type { EditorHost } from '../editor/host';
import type { FindSession } from '../search/find-session';
import { indexSourceMatches, sourceMatchAt, SOURCE_SEARCH_LIMITS, type SourceMatch, type SourceSearchIndex } from './source-search-task';
import { positionWorkspaceLayer } from './layout';
import { setButtonIcon, type IconName } from './icons';
import '../settings/theme.css';
import '../search/find-bar.css';
export { positionWorkspaceLayer } from './layout';

const refreshSearch = StateEffect.define<null>();
function control(label: string, action: () => void): HTMLButtonElement {
  const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.addEventListener('click', action); return node;
}
function iconControl(label: string, name: IconName, action: () => void): HTMLButtonElement {
  const node = control('', action);
  setButtonIcon(node, name, label);
  return node;
}
/** Literal CM search with a bounded, cancelable index. Preview offsets never enter this class. */
export class SourceSearch {
  readonly node = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly replacement = document.createElement('input');
  private readonly count = document.createElement('output');
  private readonly caseButton: HTMLButtonElement;
  private readonly previousButton: HTMLButtonElement;
  private readonly nextButton: HTMLButtonElement;
  private readonly replaceButton: HTMLButtonElement;
  private readonly toggleReplace: HTMLButtonElement;
  private readonly replaceAllButton: HTMLButtonElement;
  private readonly replaceRow = document.createElement('div');
  private readonly compartment = new Compartment();
  private query = new SearchQuery({ search: '', literal: true });
  private index?: SourceSearchIndex;
  private selected = -1;
  private returnFocus?: HTMLElement;
  private trigger?: HTMLElement;
  private revision = -1;
  private readonly cleanup: (() => void)[] = [];
  private task?: { abort: AbortController; documentId: string; revision: number; ready: Promise<void> };
  constructor(private readonly options: { parent: HTMLElement; host: EditorHost; buffers: BufferStore; session(): FindSession; feedback(message: string | MessageRef): void }) {
    this.node.className = 'qf-find-bar rw-search'; this.node.hidden = true; this.node.setAttribute('role', 'dialog'); this.node.setAttribute('aria-label', uiText("search.source"));
    this.input.type = 'search'; this.input.maxLength = SOURCE_SEARCH_LIMITS.queryLength; this.input.title = uiText('search.queryLimit', { limit: SOURCE_SEARCH_LIMITS.queryLength }); this.input.placeholder = uiText("search.find"); this.input.setAttribute('aria-label', uiText("search.source"));
    this.input.autocomplete = this.replacement.autocomplete = 'off';
    this.input.spellcheck = this.replacement.spellcheck = false;
    this.replacement.type = 'text'; this.replacement.placeholder = uiText("search.replaceWith"); this.replacement.setAttribute('aria-label', uiText("search.replaceWith")); this.count.setAttribute('aria-live', 'polite');
    this.caseButton = control('Aa', () => {
      const session = this.options.session();
      session.caseSensitive = !session.caseSensitive;
      this.caseButton.setAttribute('aria-pressed', String(session.caseSensitive));
      this.updateQuery();
    });
    this.caseButton.setAttribute('aria-label', uiText("search.caseSensitive")); this.caseButton.title = uiText("search.caseSensitive"); this.caseButton.setAttribute('aria-pressed', 'false');
    this.previousButton = iconControl(uiText('search.previous'), 'arrow-up', () => { void this.navigate(-1); });
    this.nextButton = iconControl(uiText('search.next'), 'arrow-down', () => { void this.navigate(1); });
    this.previousButton.className = 'qf-find-previous';
    const close = iconControl(uiText('search.close'), 'remove', () => this.close());
    this.replaceButton = control(uiText("search.replace"), () => { void this.replace(false); }); this.replaceAllButton = control(uiText("search.replaceAll"), () => { void this.replace(true); });
    this.replaceRow.className = 'rw-search-row qf-find-row qf-find-replace';
    this.replaceRow.id = `replace-${crypto.randomUUID()}`;
    this.replaceRow.append(this.replacement, this.replaceButton, this.replaceAllButton);
    this.toggleReplace = iconControl(uiText('menu.findReplace'), 'right', () => {
      this.setReplace(!!this.replaceRow.hidden);
      this.reposition();
      (this.replaceRow.hidden ? this.input : this.replacement).focus();
    });
    this.toggleReplace.setAttribute('aria-controls', this.replaceRow.id);
    const row = document.createElement('div');
    row.className = 'rw-search-row qf-find-row';
    row.append(this.toggleReplace, this.input, this.count, this.caseButton, this.previousButton, this.nextButton, close);
    this.node.append(row, this.replaceRow);
    this.options.parent.append(this.node);
    this.input.addEventListener('input', () => { this.options.session().text = this.input.value; this.updateQuery(); });
    this.replacement.addEventListener('input', () => { this.options.session().replacement = this.replacement.value; });
    this.input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void this.navigate(event.shiftKey ? -1 : 1); } });
    this.cleanup.push(bindPopupChrome(this.node), appI18n.subscribe(() => { this.input.title = uiText('search.queryLimit', { limit: SOURCE_SEARCH_LIMITS.queryLength }); this.renderCount(); this.updateButtons(); this.reposition(); }));
  }
  get isOpen(): boolean { return !this.node.hidden; }
  private setReplace(open: boolean): void {
    this.replaceRow.hidden = !open;
    this.toggleReplace.setAttribute('aria-expanded', String(open));
  }
  open(trigger: HTMLElement, replace = false): void {
    if (!this.options.host.mounted) return;
    this.trigger = trigger; this.setReplace(replace);
    if (!this.isOpen) {
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null; this.returnFocus = focused?.closest('.cm-editor') ? focused : trigger;
      const session = this.options.session();
      this.input.value = session.text;
      this.replacement.value = session.replacement;
      this.caseButton.setAttribute('aria-pressed', String(session.caseSensitive));
      this.node.hidden = false;
      this.install();
      this.updateQuery('open');
    }
    this.reposition();
    this.input.focus(); this.input.select();
  }
  close(restore = true): void {
    this.task?.abort.abort(); this.task = undefined; this.index = undefined;
    if (!this.isOpen) return; this.node.hidden = true;
    const host = this.options.host;
    if (host.mounted && this.compartment.get(host.view.state) !== undefined) host.view.dispatch({ effects: this.compartment.reconfigure([]) });
    if (restore && this.returnFocus?.isConnected) this.returnFocus.focus({ preventScroll: true });
  }
  refresh(): void {
    if (!this.isOpen || !this.options.host.mounted) return;
    const buffer = this.options.buffers.get(this.options.host.documentId!);
    if (this.revision !== buffer.revision) this.updateQuery(); else this.updateButtons();
  }
  reposition(): void { if (this.isOpen && this.trigger) positionWorkspaceLayer(this.node, this.trigger); }
  dispose(): void { this.close(false); for (const clean of this.cleanup) clean(); this.node.remove(); }
  private install(): void {
    const getMatches = () => this.task && this.current(this.task) ? this.index?.matches ?? [] : [];
    const extension = ViewPlugin.fromClass(class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = this.mark(view); }
      update(update: ViewUpdate) {
        if (update.docChanged) this.decorations = Decoration.none;
        else if (update.viewportChanged || update.transactions.some(t => t.effects.some(e => e.is(refreshSearch)))) this.decorations = this.mark(update.view);
      }
      private mark(view: EditorView): DecorationSet {
        const matches = getMatches(), ranges = [];
        for (const visible of view.visibleRanges) {
          for (let i = sourceMatchAt(matches, visible.from); i < matches.length && matches[i].to <= visible.to && ranges.length < SOURCE_SEARCH_LIMITS.highlights; i++) ranges.push(Decoration.mark({ class: 'rw-search-match' }).range(matches[i].from, matches[i].to));
        }
        return Decoration.set(ranges, true);
      }
    }, { decorations: value => value.decorations });
    const view = this.options.host.view;
    view.dispatch({ effects: this.compartment.get(view.state) === undefined ? StateEffect.appendConfig.of(this.compartment.of(extension)) : this.compartment.reconfigure(extension) });
  }
  private updateQuery(reason: 'open' | 'change' = 'change'): void {
    this.task?.abort.abort(); this.index = undefined; this.selected = -1;
    if (!this.options.host.mounted || !this.isOpen) return;
    const buffer = this.options.buffers.get(this.options.host.documentId!); this.revision = buffer.revision;
    const session = this.options.session();
    const resume = reason === 'open' ? session.sourceIndex(this.revision) : undefined;
    if (resume === undefined) session.clearPosition();
    this.query = new SearchQuery({ search: session.text, caseSensitive: session.caseSensitive, literal: true, regexp: false });
    if (this.input.value.length > SOURCE_SEARCH_LIMITS.queryLength) {
      this.task = undefined; this.count.textContent = uiText('search.queryLimit', { limit: SOURCE_SEARCH_LIMITS.queryLength }); this.updateButtons(); this.draw(); return;
    }
    const task = this.task = { abort: new AbortController(), documentId: buffer.documentId, revision: buffer.revision, ready: Promise.resolve() };
    this.count.textContent = this.query.valid ? uiText("search.searching") : ''; this.updateButtons(); this.draw();
    task.ready = indexSourceMatches(buffer.state, this.query, task.abort.signal).then(index => {
      if (!index || !this.current(task)) return;
      this.index = index;
      if (resume !== undefined && index.matches[resume]) this.selectMatch(resume);
      this.renderCount(); this.updateButtons(); this.draw();
    }).catch(() => { if (this.current(task)) { this.count.textContent = uiText("search.failed"); this.updateButtons(); } });
  }
  private current(task: NonNullable<SourceSearch['task']>): boolean {
    return this.task === task && !task.abort.signal.aborted && this.isOpen && this.options.host.documentId === task.documentId
      && this.options.buffers.has(task.documentId) && this.options.buffers.get(task.documentId).revision === task.revision;
  }
  private draw(): void { if (this.options.host.mounted) this.options.host.view.dispatch({ effects: refreshSearch.of(null) }); }
  private renderCount(): void {
    if (!this.query.valid) { this.count.textContent = ''; return; }
    const total = this.index?.matches.length ?? 0;
    this.count.textContent = !total ? uiText('search.none') : uiText(this.index?.limited ? 'search.limited' : 'search.count', { current: this.selected >= 0 ? this.selected + 1 : 0, total });
    this.count.dataset.durationMs = String(this.index?.durationMs ?? 0); this.count.dataset.maxSliceMs = String(this.index?.maxSliceMs ?? 0);
  }
  private updateButtons(): void {
    const host = this.options.host, writable = host.mounted && this.options.buffers.get(host.documentId!).writable;
    const composing = host.mounted && this.options.buffers.isComposing(host.documentId!);
    const available = !!this.index?.matches.length;
    this.toggleReplace.disabled = !writable || composing;
    this.previousButton.disabled = this.nextButton.disabled = !available || composing;
    this.replacement.disabled = !writable || composing; this.replaceButton.disabled = !available || !writable || composing;
    this.replaceAllButton.disabled = !available || !writable || composing || !!this.index?.limited || (this.index?.matches.length ?? 0) > SOURCE_SEARCH_LIMITS.replaceMatches;
    this.replaceAllButton.title = (this.index?.matches.length ?? 0) > SOURCE_SEARCH_LIMITS.replaceMatches || this.index?.limited ? uiText('search.replaceLimit', { limit: SOURCE_SEARCH_LIMITS.replaceMatches }) : uiText("search.undoAll");
  }
  private async navigate(direction: 1 | -1): Promise<SourceMatch | undefined> {
    const task = this.task; if (!task) return; await task.ready;
    if (!this.current(task) || !this.index?.matches.length || this.options.buffers.isComposing(task.documentId)) return;
    const matches = this.index.matches, view = this.options.host.view, selection = view.state.selection.main;
    this.selected = this.matchForSelection();
    if (this.selected < 0) {
      const position = sourceMatchAt(matches, direction === 1 ? selection.to : selection.from);
      this.selected = direction === 1 ? position % matches.length : (position - 1 + matches.length) % matches.length;
    } else this.selected = (this.selected + direction + matches.length) % matches.length;
    const match = this.selectMatch(this.selected);
    this.renderCount(); return match;
  }
  private selectMatch(index: number): SourceMatch {
    this.selected = index;
    this.options.session().rememberSource(this.revision, index);
    const match = this.index!.matches[index];
    this.options.host.view.dispatch({ selection: { anchor: match.from, head: match.to }, effects: EditorView.scrollIntoView(match.from, { y: 'center' }) });
    return match;
  }
  private matchForSelection(): number {
    const matches = this.index?.matches; if (!matches?.length || !this.options.host.mounted) return -1;
    const range = this.options.host.view.state.selection.main, index = sourceMatchAt(matches, range.from), match = matches[index];
    return match?.from === range.from && match.to === range.to ? index : -1;
  }
  private async replace(all: boolean): Promise<void> {
    const task = this.task; if (!task) return; await task.ready;
    if (!this.current(task) || !this.index?.matches.length) return;
    const buffer = this.options.buffers.get(task.documentId);
    if (!buffer.writable || this.options.buffers.isComposing(task.documentId)) { this.options.feedback(messageRef('editor.composing')); return; }
    if (all && (this.index.limited || this.index.matches.length > SOURCE_SEARCH_LIMITS.replaceMatches)) { this.options.feedback(messageRef('search.replaceLimit', { limit: SOURCE_SEARCH_LIMITS.replaceMatches })); return; }
    const revision = task.revision, text = this.replacement.value;
    let matches: readonly SourceMatch[];
    if (all) matches = this.index.matches;
    else {
      // Selection-only edits keep the same text revision. Resolve the user's
      // current source selection instead of trusting an earlier search cursor.
      this.selected = this.matchForSelection();
      if (this.selected < 0 && !this.options.host.view.state.selection.main.empty) {
        this.renderCount(); this.options.feedback(messageRef('search.selectMatch')); return;
      }
      const match = this.selected < 0 ? await this.navigate(1) : this.index.matches[this.selected];
      matches = match ? [match] : [];
    }
    const ranges: { from: number; to: number; text: string }[] = [];
    for (let index = 0; index < matches.length; index++) {
      if (!this.current(task)) return;
      const match = matches[index]; if (match) ranges.push({ ...match, text });
      if (index && index % 512 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    if (!ranges.length || !this.current(task)) return;
    if (!all) {
      const selection = this.options.host.view.state.selection.main;
      if (selection.from !== ranges[0].from || selection.to !== ranges[0].to) { this.options.feedback(messageRef('search.selectionChanged')); return; }
    }
    const commitStarted = performance.now();
    const result = this.options.host.execute({ type: 'replace', ranges, expectedRevision: revision });
    this.count.dataset.replaceCommitMs = String(performance.now() - commitStarted);
    if (!result.accepted) this.options.feedback(messageRef('editor.rejected', { reason: result.reason })); this.updateQuery();
  }
}
