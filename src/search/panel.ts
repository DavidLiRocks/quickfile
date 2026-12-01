import { SEARCH_LIMITS, type PreviewSearchResult, type PreviewSearchTarget } from './contracts';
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
  constructor(private readonly parent: HTMLElement) {}
  open(target: PreviewSearchTarget, returnFocus?: HTMLElement | null): void {
    if (this.disposed) return;
    if (this.target === target && this.root) { this.input?.focus(); this.input?.select(); return; }
    this.close(false); this.target = target;
    const doc = this.parent.ownerDocument;
    this.focus = returnFocus === undefined ? doc.activeElement as HTMLElement | null : returnFocus;
    const root = this.root = doc.createElement('section'); root.className = 'ff-preview-find'; root.setAttribute('role', 'search');
    const label = target.scope === 'pdf' ? 'PDF' : '预览'; root.setAttribute('aria-label', `${label}查找`);
    const scope = doc.createElement('strong'); scope.className = 'ff-preview-find-scope'; scope.textContent = label;
    const input = this.input = doc.createElement('input'); input.type = 'search'; input.maxLength = SEARCH_LIMITS.query; input.placeholder = `查找${label}`;
    input.setAttribute('aria-label', `查找${label}文字`); input.autocomplete = 'off'; input.spellcheck = false;
    const caseLabel = doc.createElement('label'), sensitive = this.sensitive = doc.createElement('input'); sensitive.type = 'checkbox'; caseLabel.append(sensitive, '区分大小写');
    const button = (name: string, text: string, action: () => void) => { const node = doc.createElement('button'); node.type = 'button'; node.setAttribute('aria-label', name); node.textContent = text; node.addEventListener('click', action); return node; };
    this.previous = button('上一个匹配', '↑', () => { void this.move(-1); }); this.next = button('下一个匹配', '↓', () => { void this.move(1); });
    const close = button('关闭预览查找', '×', () => this.close());
    const count = this.count = doc.createElement('output'); count.setAttribute('aria-live', 'polite'); count.textContent = '输入查找文字';
    root.append(scope, input, caseLabel, this.previous, this.next, close, count);
    input.addEventListener('input', () => this.schedule()); sensitive.addEventListener('change', () => this.schedule());
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); }
      else if (event.key === 'Enter' && event.target === input) { event.preventDefault(); if (this.timer) { clearTimeout(this.timer); this.timer = undefined; void this.search(); } else void this.move(event.shiftKey ? -1 : 1); }
    });
    this.parent.append(root); this.updateButtons(); input.focus();
  }
  close(restoreFocus = true): void {
    this.run?.abort(); this.run = undefined; if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined;
    this.target?.clear(); this.target = undefined; this.result = undefined; this.current = -1; this.sequence++;
    this.root?.remove(); this.root = undefined; this.input = undefined; this.count = undefined; this.previous = undefined; this.next = undefined; this.sensitive = undefined;
    const focus = this.focus; this.focus = undefined; if (restoreFocus && focus?.isConnected && !focus.closest('[inert]')) focus.focus({ preventScroll: true });
  }
  dispose(): void { this.close(); this.disposed = true; }
  private schedule(): void {
    this.run?.abort(); this.target?.clear(); this.result = undefined; this.current = -1; this.sequence++;
    if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined; this.updateButtons();
    if (!this.input?.value) { if (this.count) this.count.textContent = '输入查找文字'; return; }
    if (this.count) this.count.textContent = '正在查找…';
    this.timer = setTimeout(() => { this.timer = undefined; void this.search(); }, 120);
  }
  private async search(): Promise<void> {
    const target = this.target, text = this.input?.value; if (!target || !text) return;
    this.run?.abort(); const run = this.run = new AbortController(), sequence = ++this.sequence;
    try {
      const result = await target.search({ text, caseSensitive: !!this.sensitive?.checked, requestId: `find-${sequence}-${crypto.randomUUID()}` }, run.signal);
      if (this.run !== run || run.signal.aborted || sequence !== this.sequence || this.target !== target) return;
      this.result = result; this.current = -1; this.report(); this.updateButtons();
      if (result.matches.length) await this.move(1);
    } catch (cause) {
      if (this.run === run && !run.signal.aborted && this.count) this.count.textContent = cause instanceof Error && cause.name === 'AbortError' ? '预览已更新，请重新查找' : '查找失败，请重试';
    }
  }
  private async move(direction: number): Promise<void> {
    const target = this.target, result = this.result, run = this.run;
    if (!target || !result?.matches.length || !run || run.signal.aborted) return;
    const index = (this.current + direction + result.matches.length) % result.matches.length;
    try {
      const navigation = await target.navigate(result, index, run.signal);
      if (this.result !== result || this.run !== run || run.signal.aborted) return;
      if (navigation.accepted) { this.current = index; this.report(); }
      else if (this.count) this.count.textContent = navigation.reason.includes('STALE') || navigation.reason === 'CANCELLED' ? '预览已更新，请重新查找' : '匹配文字当前无法定位';
    } catch { if (this.result === result && this.count) this.count.textContent = '匹配文字当前无法定位'; }
  }
  private updateButtons(): void { const disabled = !this.result?.matches.length; if (this.previous) this.previous.disabled = disabled; if (this.next) this.next.disabled = disabled; }
  private report(): void {
    const result = this.result; if (!result || !this.count) return;
    if (result.status === 'no-text') { this.count.textContent = result.scope === 'pdf' ? '此 PDF 无可检索文本（不支持 OCR）' : '预览中没有可检索文字'; return; }
    this.count.textContent = `${this.current < 0 ? 0 : this.current + 1} / ${result.matches.length}${result.truncated ? '（达到检索限额，结果不完整）' : ''}`;
  }
}
