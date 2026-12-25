import { messageRef } from '../i18n/app';
import type { SourceSearch } from './source-search';

let loading: Promise<typeof import('./source-search')> | undefined;
const load = () => loading ??= import('./source-search').catch(cause => { loading = undefined; throw cause; });
type Options = ConstructorParameters<typeof SourceSearch>[0] & { currentContext(): string | undefined };

/** Search UI is needed only after an explicit source-search request. */
export class LazySourceSearch {
  private search?: SourceSearch;
  private pending?: { epoch: number; trigger: HTMLElement; focus: Element | null; context: string; documentId: string };
  private epoch = 0;
  private disposed = false;
  private stopWaiting?: () => void;
  constructor(private readonly options: Options) {}
  get isOpen(): boolean { return !!this.pending || !!this.search?.isOpen; }
  contains(node: Node): boolean { return this.search?.node.contains(node) ?? false; }
  open(trigger: HTMLElement, replace = false): void {
    // Document and view changes close the panel. Switching commands in the
    // same editor should keep the query, matches and original return focus.
    if (this.search?.isOpen) return this.search.open(trigger, replace);
    this.close(false);
    const context = this.options.currentContext(), documentId = this.options.host.documentId;
    if (this.disposed || !context || !documentId || !this.options.host.mounted || !trigger.isConnected) return;
    const request = this.pending = { epoch: this.epoch, trigger, focus: document.activeElement, context, documentId };
    const current = () => !this.disposed && this.pending === request && this.epoch === request.epoch
      && this.options.parent.isConnected && trigger.isConnected && this.options.host.mounted
      && this.options.host.documentId === documentId && this.options.currentContext() === context
      && document.hasFocus() && (document.activeElement === request.focus || trigger.contains(document.activeElement));
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Tab') this.close(false);
      else if (event.key === 'Escape') { this.close(false); event.preventDefault(); event.stopPropagation(); }
    };
    const pointer = (event: PointerEvent) => { if (event.target instanceof Node && !trigger.contains(event.target)) this.close(false); };
    const focus = () => { if (!current()) this.close(false); };
    trigger.setAttribute('aria-busy', 'true');
    document.addEventListener('keydown', key, true); document.addEventListener('pointerdown', pointer, true); document.addEventListener('focusin', focus, true);
    this.stopWaiting = () => {
      trigger.removeAttribute('aria-busy'); document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', pointer, true); document.removeEventListener('focusin', focus, true);
    };
    void load().then(module => {
      if (!current()) return;
      this.stopWaiting?.(); this.stopWaiting = undefined; this.pending = undefined;
      this.search ??= new module.SourceSearch(this.options);
      this.search.open(trigger, replace);
    }).catch(() => { if (current()) this.options.feedback(messageRef('search.failed')); })
      .finally(() => { if (this.pending === request) { this.pending = undefined; this.stopWaiting?.(); this.stopWaiting = undefined; } });
  }
  close(restore = true): void {
    this.epoch++; this.pending = undefined; this.stopWaiting?.(); this.stopWaiting = undefined;
    this.search?.close(restore);
  }
  refresh(): void { this.search?.refresh(); }
  reposition(): void { this.search?.reposition(); }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.close(false); this.search?.dispose(); this.search = undefined; }
}
