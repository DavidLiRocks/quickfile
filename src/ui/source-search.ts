import { Compartment, StateEffect } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { BufferStore } from '../editor/buffers';
import type { EditorHost } from '../editor/host';
import { indexSourceMatches, sourceMatchAt, SOURCE_SEARCH_LIMITS, type SourceMatch, type SourceSearchIndex } from './source-search-task';

const refreshSearch = StateEffect.define<null>();
function control(label: string, action: () => void): HTMLButtonElement {
  const node = document.createElement('button'); node.type = 'button'; node.textContent = label; node.addEventListener('click', action); return node;
}
export function positionWorkspaceLayer(node: HTMLElement, trigger: HTMLElement): void {
  const rect = trigger.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - node.offsetWidth - 8))}px`;
  node.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - node.offsetHeight - 8))}px`;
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
  private readonly replaceAllButton: HTMLButtonElement;
  private readonly replaceRow = document.createElement('div');
  private readonly compartment = new Compartment();
  private query = new SearchQuery({ search: '', literal: true });
  private index?: SourceSearchIndex;
  private selected = -1;
  private returnFocus?: HTMLElement;
  private trigger?: HTMLElement;
  private revision = -1;
  private caseSensitive = false;
  private task?: { abort: AbortController; documentId: string; revision: number; ready: Promise<void> };
  constructor(private readonly options: { parent: HTMLElement; host: EditorHost; buffers: BufferStore; feedback(message: string): void }) {
    this.node.className = 'rw-popover rw-search'; this.node.hidden = true; this.node.setAttribute('role', 'dialog'); this.node.setAttribute('aria-label', '源文查找与替换');
    const scope = document.createElement('strong'); scope.textContent = '源文查找';
    this.input.type = 'search'; this.input.maxLength = SOURCE_SEARCH_LIMITS.queryLength; this.input.title = `最多 ${SOURCE_SEARCH_LIMITS.queryLength} 个字符`; this.input.placeholder = '查找源文'; this.input.setAttribute('aria-label', '查找源文');
    this.replacement.type = 'text'; this.replacement.placeholder = '替换为'; this.replacement.setAttribute('aria-label', '替换为'); this.count.setAttribute('aria-live', 'polite');
    this.caseButton = control('Aa', () => { this.caseSensitive = !this.caseSensitive; this.caseButton.setAttribute('aria-pressed', String(this.caseSensitive)); this.updateQuery(); });
    this.caseButton.setAttribute('aria-label', '区分大小写'); this.caseButton.title = '区分大小写'; this.caseButton.setAttribute('aria-pressed', 'false');
    this.previousButton = control('上一处', () => { void this.navigate(-1); }); this.nextButton = control('下一处', () => { void this.navigate(1); });
    const row = document.createElement('div'); row.className = 'rw-search-row'; row.append(this.input, this.caseButton, this.previousButton, this.nextButton);
    this.replaceButton = control('替换', () => { void this.replace(false); }); this.replaceAllButton = control('全部替换', () => { void this.replace(true); });
    this.replaceRow.className = 'rw-search-row'; this.replaceRow.append(this.replacement, this.replaceButton, this.replaceAllButton);
    this.node.append(scope, row, this.count, this.replaceRow, control('关闭查找', () => this.close())); this.options.parent.append(this.node);
    this.input.addEventListener('input', () => this.updateQuery());
    this.input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void this.navigate(event.shiftKey ? -1 : 1); } });
  }
  get isOpen(): boolean { return !this.node.hidden; }
  open(trigger: HTMLElement, replace = false): void {
    if (!this.options.host.mounted) return;
    if (!this.isOpen) {
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null; this.returnFocus = focused?.closest('.cm-editor') ? focused : trigger;
      this.input.value = ''; this.replacement.value = ''; this.selected = -1; this.revision = -1;
    }
    this.trigger = trigger; this.replaceRow.hidden = !replace; this.node.hidden = false; this.install(); this.updateQuery(); positionWorkspaceLayer(this.node, trigger); this.input.focus();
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
  dispose(): void { this.close(false); this.node.remove(); }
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
  private updateQuery(): void {
    this.task?.abort.abort(); this.index = undefined; this.selected = -1;
    if (!this.options.host.mounted || !this.isOpen) return;
    const buffer = this.options.buffers.get(this.options.host.documentId!); this.revision = buffer.revision;
    this.query = new SearchQuery({ search: this.input.value, caseSensitive: this.caseSensitive, literal: true, regexp: false });
    if (this.input.value.length > SOURCE_SEARCH_LIMITS.queryLength) {
      this.task = undefined; this.count.textContent = `查找文字最多 ${SOURCE_SEARCH_LIMITS.queryLength} 个字符`; this.updateButtons(); this.draw(); return;
    }
    const task = this.task = { abort: new AbortController(), documentId: buffer.documentId, revision: buffer.revision, ready: Promise.resolve() };
    this.count.textContent = this.query.valid ? '正在查找…' : '输入要查找的文字'; this.updateButtons(); this.draw();
    task.ready = indexSourceMatches(buffer.state, this.query, task.abort.signal).then(index => {
      if (!index || !this.current(task)) return;
      this.index = index; this.renderCount(); this.updateButtons(); this.draw();
    }).catch(() => { if (this.current(task)) { this.count.textContent = '查找未完成，请重试'; this.updateButtons(); } });
  }
  private current(task: NonNullable<SourceSearch['task']>): boolean {
    return this.task === task && !task.abort.signal.aborted && this.isOpen && this.options.host.documentId === task.documentId
      && this.options.buffers.has(task.documentId) && this.options.buffers.get(task.documentId).revision === task.revision;
  }
  private draw(): void { if (this.options.host.mounted) this.options.host.view.dispatch({ effects: refreshSearch.of(null) }); }
  private renderCount(): void {
    if (!this.query.valid) { this.count.textContent = '输入要查找的文字'; return; }
    const total = this.index?.matches.length ?? 0;
    this.count.textContent = !total ? '无匹配' : this.index?.limited ? `${this.selected >= 0 ? `${this.selected + 1} / ` : ''}${SOURCE_SEARCH_LIMITS.matches.toLocaleString('en-US')}+ 处匹配（仅统计与定位前 ${SOURCE_SEARCH_LIMITS.matches.toLocaleString('en-US')} 处）`
      : `${this.selected >= 0 ? `${this.selected + 1} / ` : ''}${total} 处匹配`;
    this.count.dataset.durationMs = String(this.index?.durationMs ?? 0); this.count.dataset.maxSliceMs = String(this.index?.maxSliceMs ?? 0);
  }
  private updateButtons(): void {
    const host = this.options.host, writable = host.mounted && this.options.buffers.get(host.documentId!).writable;
    const composing = host.mounted && this.options.buffers.isComposing(host.documentId!);
    const available = !!this.index?.matches.length;
    this.previousButton.disabled = this.nextButton.disabled = !available || composing;
    this.replacement.disabled = !writable || composing; this.replaceButton.disabled = !available || !writable || composing;
    this.replaceAllButton.disabled = !available || !writable || composing || !!this.index?.limited || (this.index?.matches.length ?? 0) > SOURCE_SEARCH_LIMITS.replaceMatches;
    this.replaceAllButton.title = (this.index?.matches.length ?? 0) > SOURCE_SEARCH_LIMITS.replaceMatches || this.index?.limited ? `全部替换最多 ${SOURCE_SEARCH_LIMITS.replaceMatches.toLocaleString('en-US')} 处，请缩小查找范围` : '一次撤销可恢复全部替换';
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
    const match = matches[this.selected];
    view.dispatch({ selection: { anchor: match.from, head: match.to }, effects: EditorView.scrollIntoView(match.from, { y: 'center' }) }); this.renderCount(); return match;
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
    if (!buffer.writable || this.options.buffers.isComposing(task.documentId)) { this.options.feedback('当前无法替换源文，请完成输入后重试。'); return; }
    if (all && (this.index.limited || this.index.matches.length > SOURCE_SEARCH_LIMITS.replaceMatches)) { this.options.feedback(`全部替换最多 ${SOURCE_SEARCH_LIMITS.replaceMatches.toLocaleString('en-US')} 处，请缩小查找范围。`); return; }
    const revision = task.revision, text = this.replacement.value;
    let matches: readonly SourceMatch[];
    if (all) matches = this.index.matches;
    else {
      // Selection-only edits keep the same text revision. Resolve the user's
      // current source selection instead of trusting an earlier search cursor.
      this.selected = this.matchForSelection();
      if (this.selected < 0 && !this.options.host.view.state.selection.main.empty) {
        this.renderCount(); this.options.feedback('当前选区不是查找匹配，请先选择匹配再替换。'); return;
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
      if (selection.from !== ranges[0].from || selection.to !== ranges[0].to) { this.options.feedback('源文选区已变化，请重新选择匹配后替换。'); return; }
    }
    const commitStarted = performance.now();
    const result = this.options.host.execute({ type: 'replace', ranges, expectedRevision: revision });
    this.count.dataset.replaceCommitMs = String(performance.now() - commitStarted);
    if (!result.accepted) this.options.feedback(`替换未执行：${result.reason}`); this.updateQuery();
  }
}
