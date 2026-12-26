import { SEARCH_LIMITS, type PreviewSearchResult, type PreviewSearchTarget } from './contracts';
import { FindSession } from './find-session';
import { I18nService } from '../i18n/service';
import { icon, type IconName } from '../ui/icons';
import '../settings/theme.css';
import './find-bar.css';

/** Preview Find is search-only, even for documents with editable source. */
export class PreviewFindPanel {
  private root?: HTMLElement;
  private input?: HTMLInputElement;
  private count?: HTMLElement;
  private previous?: HTMLButtonElement;
  private next?: HTMLButtonElement;
  private target?: PreviewSearchTarget;
  private result?: PreviewSearchResult;
  private current = -1;
  private run?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private focus?: HTMLElement | null;
  private disposed = false;
  private sequence = 0;
  private session = new FindSession();
  private documentId?: string;
  private readonly i18n: I18nService;
  private readonly unlocale: () => void;
  private statusKey = 'search.prompt';
  constructor(private readonly parent: HTMLElement, options: { i18n?: I18nService } = {}) {
    this.i18n = options.i18n ?? new I18nService({ languages: navigator.languages });
    this.unlocale = this.i18n.subscribe(() => this.refreshLabels());
    this.ownedLocale = !options.i18n;
  }
  private readonly ownedLocale: boolean;
  private status(key: string): void {
    this.statusKey = key;
    if (this.count) this.count.textContent = key === 'search.prompt' ? '' : this.i18n.message(key);
  }
  private refreshLabels(): void {
    if (!this.root || !this.input) return;
    const find = this.i18n.message(this.target?.scope === 'pdf' ? 'search.pdf' : 'search.preview');
    this.root.dir = this.i18n.snapshot().direction; this.root.setAttribute('aria-label', find);
    this.input.placeholder = this.i18n.message('search.find'); this.input.setAttribute('aria-label', find);
    for (const button of this.root.querySelectorAll('button')) {
      button.title = this.i18n.message(button.dataset.message!);
      button.setAttribute('aria-label', button.title);
    }
    if (this.result && !this.statusKey) this.report(); else this.status(this.statusKey || 'search.prompt');
  }
  open(target: PreviewSearchTarget, returnFocus?: HTMLElement | null, session?: FindSession): void {
    if (this.disposed) return;
    if (this.target === target && this.root) { this.input?.focus(); this.input?.select(); return; }
    this.close(false); this.target = target;
    if (session) this.session = session;
    else if (this.documentId !== target.stamp.documentId) this.session = new FindSession();
    this.documentId = target.stamp.documentId;
    const doc = this.parent.ownerDocument;
    this.focus = returnFocus === undefined ? doc.activeElement as HTMLElement | null : returnFocus;
    const root = this.root = doc.createElement('section'); root.className = 'qf-find-bar qf-preview-find'; root.setAttribute('role', 'search');
    const input = this.input = doc.createElement('input'); input.type = 'search'; input.maxLength = SEARCH_LIMITS.query;
    input.autocomplete = 'off'; input.spellcheck = false;
    input.value = this.session.text;
    const button = (key: string, glyph: IconName | 'Aa', action: () => void) => {
      const node = doc.createElement('button');
      node.type = 'button';
      node.dataset.message = key;
      node.append(glyph === 'Aa' ? glyph : icon(glyph));
      node.addEventListener('click', action);
      return node;
    };
    const sensitive = button('search.caseSensitive', 'Aa', () => {
      this.session.caseSensitive = !this.session.caseSensitive;
      sensitive.setAttribute('aria-pressed', String(this.session.caseSensitive));
      this.schedule();
    });
    sensitive.setAttribute('aria-pressed', String(this.session.caseSensitive));
    this.previous = button('search.previous', 'arrow-up', () => { void this.move(-1); });
    this.next = button('search.next', 'arrow-down', () => { void this.move(1); });
    this.previous.className = 'qf-find-previous';
    const close = button('search.close', 'remove', () => this.close());
    const count = this.count = doc.createElement('output'); count.setAttribute('aria-live', 'polite');
    this.statusKey = 'search.prompt';
    const row = doc.createElement('div');
    row.className = 'qf-find-row';
    row.append(input, count, sensitive, this.previous, this.next, close);
    root.append(row);
    input.addEventListener('input', () => {
      this.session.text = input.value;
      this.schedule();
    });
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
      else if (event.key === 'Enter' && event.target === input) { event.preventDefault(); if (this.timer) { clearTimeout(this.timer); this.timer = undefined; void this.search(); } else void this.move(event.shiftKey ? -1 : 1); }
    });
    doc.addEventListener('pointerdown', this.outside, true);
    doc.defaultView?.addEventListener('blur', this.frameFocus);
    this.parent.append(root); this.refreshLabels(); this.updateButtons(); input.focus(); input.select();
    if (input.value) {
      this.status('search.searching');
      void this.search(this.session.previewIndex(target.stamp));
    }
  }
  private readonly outside = (event: PointerEvent) => {
    if (event.target instanceof Node && !this.root?.contains(event.target)) this.close(false);
  };
  private readonly frameFocus = () => {
    // Pointer events inside the sandboxed HTML preview don't reach the parent.
    queueMicrotask(() => {
      if (this.parent.ownerDocument.activeElement instanceof HTMLIFrameElement) this.close(false);
    });
  };
  close(restoreFocus = true): void {
    this.parent.ownerDocument.removeEventListener('pointerdown', this.outside, true);
    this.parent.ownerDocument.defaultView?.removeEventListener('blur', this.frameFocus);
    this.run?.abort(); this.run = undefined; if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined;
    this.target?.clear(); this.target = undefined; this.result = undefined; this.current = -1; this.sequence++;
    this.root?.remove(); this.root = undefined; this.input = undefined; this.count = undefined; this.previous = undefined; this.next = undefined;
    const focus = this.focus; this.focus = undefined; if (restoreFocus && focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
  }
  dispose(): void { this.close(); this.disposed = true; this.unlocale(); if (this.ownedLocale) this.i18n.dispose(); }
  private schedule(): void {
    this.run?.abort(); this.target?.clear(); this.result = undefined; this.current = -1; this.sequence++;
    this.session.clearPosition();
    if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined; this.updateButtons();
    if (!this.input?.value) { this.status('search.prompt'); return; }
    this.status('search.searching');
    this.timer = setTimeout(() => { this.timer = undefined; void this.search(); }, 120);
  }
  private async search(initialIndex = 0): Promise<void> {
    const target = this.target, text = this.input?.value; if (!target || !text) return;
    this.run?.abort(); const run = this.run = new AbortController(), sequence = ++this.sequence;
    try {
      const result = await target.search({ text, caseSensitive: this.session.caseSensitive, requestId: `find-${sequence}-${crypto.randomUUID()}` }, run.signal);
      if (this.run !== run || run.signal.aborted || sequence !== this.sequence || this.target !== target) return;
      this.result = result; this.current = -1; this.statusKey = ''; this.report(); this.updateButtons();
      if (result.matches.length) await this.locate(initialIndex < result.matches.length ? initialIndex : 0);
      else this.session.clearPosition();
    } catch (cause) {
      if (this.run === run && !run.signal.aborted && this.count) this.status(cause instanceof Error && cause.name === 'AbortError' ? 'search.stale' : 'search.failed');
    }
  }
  private move(direction: number): void {
    const total = this.result?.matches.length;
    if (total) void this.locate((this.current + direction + total) % total);
  }
  private async locate(index: number): Promise<void> {
    const target = this.target, result = this.result, run = this.run;
    if (!target || !result?.matches.length || !run || run.signal.aborted) return;
    try {
      const navigation = await target.navigate(result, index, run.signal);
      if (this.result !== result || this.run !== run || run.signal.aborted) return;
      if (navigation.accepted) {
        this.current = index;
        this.session.rememberPreview(result.stamp, index);
        this.statusKey = ''; this.report();
      }
      else if (this.count) this.status(navigation.reason.includes('STALE') || navigation.reason === 'CANCELLED' ? 'search.stale' : 'search.unlocatable');
    } catch { if (this.result === result && this.count) this.status('search.unlocatable'); }
  }
  private updateButtons(): void { const disabled = !this.result?.matches.length; if (this.previous) this.previous.disabled = disabled; if (this.next) this.next.disabled = disabled; }
  private report(): void {
    const result = this.result; if (!result || !this.count) return;
    if (result.status === 'no-text') { this.status(result.scope === 'pdf' ? 'search.noPdfText' : 'search.noText'); return; }
    if (!result.matches.length && !result.truncated) { this.status('search.none'); return; }
    this.count.textContent = this.i18n.message(result.truncated ? 'search.limited' : 'search.count', { current: this.current < 0 ? 0 : this.current + 1, total: result.matches.length });
  }
}
