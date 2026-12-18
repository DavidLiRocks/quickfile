import { SEARCH_LIMITS, type PreviewSearchResult, type PreviewSearchTarget } from './contracts';
import { I18nService } from '../i18n/service';
import { icon, type IconName } from '../ui/icons';
import '../settings/theme.css';
import './panel.css';

/** Independent preview/PDF find popover. It never exposes source replacement. */
export class PreviewFindPanel {
  private root?: HTMLElement;
  private input?: HTMLInputElement;
  private count?: HTMLElement;
  private previous?: HTMLButtonElement;
  private next?: HTMLButtonElement;
  private sensitive?: HTMLInputElement;
  private target?: PreviewSearchTarget;
  private result?: PreviewSearchResult;
  private current = -1;
  private run?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private focus?: HTMLElement | null;
  private disposed = false;
  private sequence = 0;
  private readonly i18n: I18nService;
  private readonly unlocale: () => void;
  private statusKey = 'search.prompt';
  constructor(private readonly parent: HTMLElement, options: { i18n?: I18nService } = {}) {
    this.i18n = options.i18n ?? new I18nService({ languages: navigator.languages });
    this.unlocale = this.i18n.subscribe(() => this.refreshLabels());
    this.ownedLocale = !options.i18n;
  }
  private readonly ownedLocale: boolean;
  private status(key: string): void { this.statusKey = key; if (this.count) this.count.textContent = this.i18n.message(key); }
  private refreshLabels(): void {
    if (!this.root || !this.input) return;
    const find = this.i18n.message(this.target?.scope === 'pdf' ? 'search.pdf' : 'search.preview');
    this.root.dir = this.i18n.snapshot().direction; this.root.setAttribute('aria-label', find);
    this.input.placeholder = find; this.input.setAttribute('aria-label', find);
    this.root.querySelector('strong')!.textContent = this.target?.scope === 'pdf' ? 'PDF' : this.i18n.message('mode.preview');
    this.root.querySelector('.qf-find-case')!.textContent = this.i18n.message('search.caseSensitive');
    this.previous?.setAttribute('aria-label', this.i18n.message('search.previous')); this.next?.setAttribute('aria-label', this.i18n.message('search.next'));
    this.root.querySelector('.qf-find-close')!.setAttribute('aria-label', this.i18n.message('search.close'));
    if (this.result && !this.statusKey) this.report(); else this.status(this.statusKey || 'search.prompt');
  }
  open(target: PreviewSearchTarget, returnFocus?: HTMLElement | null): void {
    if (this.disposed) return;
    if (this.target === target && this.root) { this.input?.focus(); this.input?.select(); return; }
    this.close(false); this.target = target;
    const doc = this.parent.ownerDocument;
    this.focus = returnFocus === undefined ? doc.activeElement as HTMLElement | null : returnFocus;
    const root = this.root = doc.createElement('section'); root.className = 'qf-preview-find'; root.setAttribute('role', 'search');
    const label = target.scope === 'pdf' ? 'PDF' : this.i18n.message('mode.preview');
    const scope = doc.createElement('strong'); scope.className = 'qf-preview-find-scope'; scope.textContent = label;
    const input = this.input = doc.createElement('input'); input.type = 'search'; input.maxLength = SEARCH_LIMITS.query;
    input.autocomplete = 'off'; input.spellcheck = false;
    const caseLabel = doc.createElement('label'), sensitive = this.sensitive = doc.createElement('input'), caseText = doc.createElement('span'); caseText.className = 'qf-find-case'; sensitive.type = 'checkbox'; caseLabel.append(sensitive, caseText);
    const button = (name: string, glyph: IconName, action: () => void) => { const node = doc.createElement('button'); node.type = 'button'; node.setAttribute('aria-label', name); node.append(icon(glyph)); node.addEventListener('click', action); return node; };
    this.previous = button(this.i18n.message('search.previous'), 'arrow-up', () => { void this.move(-1); }); this.next = button(this.i18n.message('search.next'), 'arrow-down', () => { void this.move(1); });
    const close = button(this.i18n.message('search.close'), 'remove', () => this.close()); close.className = 'qf-find-close';
    const count = this.count = doc.createElement('output'); count.setAttribute('aria-live', 'polite'); this.status('search.prompt');
    root.append(scope, input, caseLabel, this.previous, this.next, close, count);
    input.addEventListener('input', () => this.schedule()); sensitive.addEventListener('change', () => this.schedule());
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
      else if (event.key === 'Enter' && event.target === input) { event.preventDefault(); if (this.timer) { clearTimeout(this.timer); this.timer = undefined; void this.search(); } else void this.move(event.shiftKey ? -1 : 1); }
    });
    this.parent.append(root); this.refreshLabels(); this.updateButtons(); input.focus();
  }
  close(restoreFocus = true): void {
    this.run?.abort(); this.run = undefined; if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined;
    this.target?.clear(); this.target = undefined; this.result = undefined; this.current = -1; this.sequence++;
    this.root?.remove(); this.root = undefined; this.input = undefined; this.count = undefined; this.previous = undefined; this.next = undefined; this.sensitive = undefined;
    const focus = this.focus; this.focus = undefined; if (restoreFocus && focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
  }
  dispose(): void { this.close(); this.disposed = true; this.unlocale(); if (this.ownedLocale) this.i18n.dispose(); }
  private schedule(): void {
    this.run?.abort(); this.target?.clear(); this.result = undefined; this.current = -1; this.sequence++;
    if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined; this.updateButtons();
    if (!this.input?.value) { this.status('search.prompt'); return; }
    this.status('search.searching');
    this.timer = setTimeout(() => { this.timer = undefined; void this.search(); }, 120);
  }
  private async search(): Promise<void> {
    const target = this.target, text = this.input?.value; if (!target || !text) return;
    this.run?.abort(); const run = this.run = new AbortController(), sequence = ++this.sequence;
    try {
      const result = await target.search({ text, caseSensitive: !!this.sensitive?.checked, requestId: `find-${sequence}-${crypto.randomUUID()}` }, run.signal);
      if (this.run !== run || run.signal.aborted || sequence !== this.sequence || this.target !== target) return;
      this.result = result; this.current = -1; this.statusKey = ''; this.report(); this.updateButtons();
      if (result.matches.length) await this.move(1);
    } catch (cause) {
      if (this.run === run && !run.signal.aborted && this.count) this.status(cause instanceof Error && cause.name === 'AbortError' ? 'search.stale' : 'search.failed');
    }
  }
  private async move(direction: number): Promise<void> {
    const target = this.target, result = this.result, run = this.run;
    if (!target || !result?.matches.length || !run || run.signal.aborted) return;
    const index = (this.current + direction + result.matches.length) % result.matches.length;
    try {
      const navigation = await target.navigate(result, index, run.signal);
      if (this.result !== result || this.run !== run || run.signal.aborted) return;
      if (navigation.accepted) { this.current = index; this.statusKey = ''; this.report(); }
      else if (this.count) this.status(navigation.reason.includes('STALE') || navigation.reason === 'CANCELLED' ? 'search.stale' : 'search.unlocatable');
    } catch { if (this.result === result && this.count) this.status('search.unlocatable'); }
  }
  private updateButtons(): void { const disabled = !this.result?.matches.length; if (this.previous) this.previous.disabled = disabled; if (this.next) this.next.disabled = disabled; }
  private report(): void {
    const result = this.result; if (!result || !this.count) return;
    if (result.status === 'no-text') { this.status(result.scope === 'pdf' ? 'search.noPdfText' : 'search.noText'); return; }
    this.count.textContent = this.i18n.message(result.truncated ? 'search.limited' : 'search.count', { current: this.current < 0 ? 0 : this.current + 1, total: result.matches.length });
  }
}
