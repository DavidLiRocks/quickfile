import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, lineNumbers, type DecorationSet } from '@codemirror/view';
import { createTextPreviewSearchTarget } from '../search/text-target';
import type { PreviewSearchTarget } from '../search/contracts';
import { defaultViewState, type ViewState } from '../domain/document';
import { readerError, ReaderFailure } from '../domain/errors';
import type { OutlineItem, OutlineTarget } from '../domain/outline';
import { languageExtensions } from '../editor/languages';
import { FormatterClient } from '../formatters/client';
import { assertFormatSize, sameStamp } from '../formatters/contracts';
import type { RenderContext, TextPreviewAdapter, TextPreviewInput } from './contracts';
import { ThemeService, type ThemeProvider } from '../settings/theme';
import { EditorThemeBinding } from '../settings/editor-theme';
import { I18nService } from '../i18n/service';

/** CM renders only its viewport; the preview has its own immutable, read-only state. */
export interface TextLinePreviewOptions { readonly formatter?: Pick<FormatterClient, 'format'>; readonly themeProvider?: ThemeProvider; readonly i18n?: I18nService }
export function createTextLinePreview(options: TextLinePreviewOptions = {}): TextPreviewAdapter {
  let input: TextPreviewInput | undefined, context: RenderContext | undefined, state: EditorState | undefined, view: EditorView | undefined, shell: HTMLElement | undefined;
  let saved: ViewState = defaultViewState('text'), disposed = false, interactive = false, raw = true, driver: 'source' | 'preview' = 'source';
  let searchTarget: PreviewSearchTarget | undefined;
  const matchEffect = StateEffect.define<{from:number;to:number}|null>();
  const matchField = StateField.define<DecorationSet>({ create: () => Decoration.none, update(value, transaction) { for (const effect of transaction.effects) if (effect.is(matchEffect)) return effect.value ? Decoration.set([Decoration.mark({class: 'qf-reading-match'}).range(effect.value.from, effect.value.to)]) : Decoration.none; return value.map(transaction.changes); }, provide: field => EditorView.decorations.from(field) });
  let syncing = false, detach: (() => void) | undefined;
  const ownedFormatter = options.formatter ? undefined : new FormatterClient();
  const formatter = options.formatter ?? ownedFormatter!, formatTask = new AbortController(), cleanup: (() => void)[] = [];
  const theme = options.themeProvider ?? new ThemeService('auto', matchMedia('(prefers-color-scheme: dark)'));
  const i18n = options.i18n ?? new I18nService({ languages: navigator.languages }), labelCompartment = new Compartment();
  if (!options.themeProvider) cleanup.push(() => (theme as ThemeService).dispose());
  if (!options.i18n) cleanup.push(() => i18n.dispose());
  const label = () => EditorView.contentAttributes.of({ 'aria-label': i18n.message(input?.snapshot.kind === 'code' ? 'preview.code' : 'preview.text'), 'aria-readonly': 'true', dir: 'ltr' });
  const check = () => { if (disposed) throw new DOMException('Cancelled', 'AbortError'); context!.signal.throwIfAborted(); };
  const lineY = (line: number) => {
    const n = Math.max(0, Math.min(view!.state.doc.lines - 1, Math.floor(line))), block = view!.lineBlockAt(view!.state.doc.line(n + 1).from);
    return view!.documentPadding.top + block.top + (line - n) * block.height;
  };
  const lineAt = (y: number) => {
    const top = Math.max(0, y - view!.documentPadding.top), block = view!.lineBlockAtHeight(top);
    return view!.state.doc.lineAt(block.from).number - 1 + Math.max(0, Math.min(1, (top - block.top) / Math.max(1, block.height)));
  };
  const synchronize = () => {
    if (!interactive || !raw || !view || !input?.sourceViewport || !('syncEnabled' in saved) || !saved.syncEnabled || syncing) return;
    syncing = true;
    try {
      const source = input.sourceViewport;
      if (driver === 'source') view.scrollDOM.scrollTop = lineY(source.yToLine(source.geometry().scrollTop));
      else source.scrollTo(source.lineToY(lineAt(view.scrollDOM.scrollTop)));
    } finally { syncing = false; }
  };
  const adapter: TextPreviewAdapter = {
    async prepareText(next, run) {
      if (input) throw new Error('TEXT_PREVIEW_SINGLE_USE');
      if (!['code', 'text'].includes(next.snapshot.kind) || next.snapshot.documentId !== run.documentId) throw new ReaderFailure(readerError('READ_CONTRACT', next.stamp.requestId));
      input = next; context = run; saved = defaultViewState(next.snapshot.kind); check(); assertFormatSize(next.snapshot.text);
      const abort = () => { formatTask.abort(); ownedFormatter?.dispose(); }; run.signal.addEventListener('abort', abort, { once: true }); cleanup.push(() => run.signal.removeEventListener('abort', abort));
      let text = next.snapshot.text;
      if (next.snapshot.kind === 'code' && next.snapshot.language && next.formatting !== false) {
        const reply = await formatter.format({ stamp: next.stamp, language: next.snapshot.language, text }, formatTask.signal); check();
        if (!sameStamp(reply.stamp, next.stamp)) throw new ReaderFailure(readerError('CANCELLED', next.stamp.requestId));
        if (reply.ok) text = reply.text;
        else run.publish({ type: 'diagnostic', error: readerError(`FORMAT_${reply.code}`, next.stamp.requestId, { retryable: reply.code === 'ENGINE' || reply.code === 'TIMEOUT' }) });
      }
      raw = text === next.snapshot.text;
      searchTarget = createTextPreviewSearchTarget({ text, stamp: next.stamp, signal: run.signal, isCurrent: () => interactive && !disposed && !!view,
        navigate(from, to, signal) { check(); signal.throwIfAborted(); if (!interactive || !view) return { accepted: false, reason: 'STALE_RESULT' }; driver = 'preview'; view.dispatch({ effects: [matchEffect.of({from,to}), EditorView.scrollIntoView(from, {y:'center'})] }); return { accepted: true }; },
        clear() { if (view && !disposed) view.dispatch({ effects: matchEffect.of(null) }); } });
      const extensions = await languageExtensions(next.snapshot.kind === 'code' && next.snapshot.language ? next.snapshot.language : 'text'); check();
      state = EditorState.create({ doc: text, extensions: [extensions, matchField, lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false),
        labelCompartment.of(label()),
        ...(next.wrap ?? next.snapshot.kind === 'text' ? [EditorView.lineWrapping] : []),
        EditorView.theme({ '.qf-reading-match': { backgroundColor: '#ffbd2780', outline: '1px solid #b66b00' }, '&': { height: '100%', minHeight: '0', minWidth: '0', boxSizing: 'border-box', overflow: 'hidden', padding: next.snapshot.kind === 'text' ? '20px' : '16px' }, '@container (max-width: 480px)': { '&': { padding: '16px' } }, '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '13px', lineHeight: '1.6', overscrollBehavior: 'contain' }, '.cm-content': { padding: '0' }, '.cm-gutters': { background: 'transparent', border: 'none' } }),
      ] });
    },
    async mount(container) {
      check(); if (!state || view) throw new Error('TEXT_PREVIEW_MOUNT_ORDER');
      shell = container.ownerDocument.createElement('section'); shell.className = 'qf-line-reading';
      shell.style.cssText = 'height:100%;min-height:0;min-width:0;container-type:inline-size;overflow:hidden'; container.append(shell);
      view = new EditorView({ state, parent: shell });
      const themeBinding = new EditorThemeBinding(view); themeBinding.set(theme.snapshot().effective);
      cleanup.push(theme.subscribe(value => { if (view && !disposed) themeBinding.set(value.effective); }), i18n.subscribe(() => { if (view && !disposed) view.dispatch({ effects: labelCompartment.reconfigure(label()) }); }));
      const intent = () => { if (interactive) driver = 'preview'; };
      for (const type of ['wheel', 'touchstart', 'pointerdown']) { view.scrollDOM.addEventListener(type, intent, { passive: true }); cleanup.push(() => view?.scrollDOM.removeEventListener(type, intent)); }
      const key = (event: KeyboardEvent) => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) intent(); };
      view.dom.addEventListener('keydown', key); cleanup.push(() => view?.dom.removeEventListener('keydown', key));
      const scroll = () => { synchronize(); if (interactive) context!.publish({ type: 'view', viewState: adapter.capture() }); };
      view.scrollDOM.addEventListener('scroll', scroll, { passive: true }); cleanup.push(() => view?.scrollDOM.removeEventListener('scroll', scroll));
      if (input?.sourceViewport) detach = input.sourceViewport.subscribe(event => { if (!interactive) return; if (event === 'intent') driver = 'source'; else synchronize(); });
    },
    async restore(next) {
      check(); if (next.kind !== input!.snapshot.kind || !('preview' in next)) return;
      saved = next; driver = next.driver;
      const anchor = next.preview, line = anchor.id?.startsWith('line:') ? Number(anchor.id.slice(5)) + anchor.ratio : null;
      view!.scrollDOM.scrollTop = line !== null && Number.isFinite(line) ? lineY(line) : anchor.fallbackRatio * Math.max(0, view!.scrollDOM.scrollHeight - view!.scrollDOM.clientHeight);
      view!.scrollDOM.scrollLeft = next.previewX;
    },
    capture() {
      if (!view || !('preview' in saved)) return saved;
      const line = lineAt(view.scrollDOM.scrollTop), source = input?.sourceViewport, sourceLine = source?.yToLine(source.geometry().scrollTop);
      saved = { ...saved, ...(sourceLine === undefined ? {} : { sourceLine: Math.floor(sourceLine), sourceLineRatio: sourceLine % 1, sourceX: source!.geometry().scrollLeft }),
        preview: { id: `line:${Math.floor(line)}`, ratio: line % 1, fallbackRatio: view.scrollDOM.scrollTop / Math.max(1, view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight) }, previewX: view.scrollDOM.scrollLeft, driver };
      return saved;
    },
    getOutline(): readonly OutlineItem[] { return []; },
    async navigate(_target: OutlineTarget) { check(); },
    getSearchTarget() { return interactive && !disposed ? searchTarget ?? null : null; },
    setInteractive(enabled) { interactive = enabled; if (!enabled) searchTarget?.clear(); },
    async dispose() { if (disposed) return; formatTask.abort(); searchTarget?.clear(); searchTarget = undefined; disposed = true; interactive = false; detach?.(); for (const release of cleanup.splice(0)) release(); ownedFormatter?.dispose(); view?.destroy(); shell?.remove(); shell = undefined; view = undefined; state = undefined; },
  };
  return adapter;
}
