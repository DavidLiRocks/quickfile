import type { DocumentKind, LayoutState, ViewMode } from '../domain/document';
export function positionWorkspaceLayer(node: HTMLElement, trigger: HTMLElement): void {
  const rect = trigger.getBoundingClientRect();
  node.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - node.offsetWidth - 8))}px`;
  node.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - node.offsetHeight - 8))}px`;
}
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export interface EffectiveLayout { sidebar: number; minimum: number }
export function effectiveLayout(layout: LayoutState, width: number, mode: ViewMode, toolbarKind?: DocumentKind): EffectiveLayout {
  // Reserve the full editing strip or the widest PDF page counter. Only cap
  // the displayed sidebar; the saved width still applies in wider views.
  const toolbar = toolbarKind === 'markdown' && mode !== 'preview' ? 540 : toolbarKind === 'pdf' ? 400 : 0;
  const minimum = Math.max(mode === 'split' ? 521 : 320, toolbar);
  const preferred = clamp(layout.sidebarWidth, 180, 420);
  const sidebar = Math.min(preferred, width - toolbar);
  return { minimum, sidebar: layout.sidebarVisible && sidebar >= 180 && width - sidebar >= minimum ? sidebar : 0 };
}
export function interaction(active: boolean): void {
  document.documentElement.classList.toggle('qf-interacting', active);
  document.dispatchEvent(new CustomEvent('qf-interaction', { detail: active }));
}
/** A temporary shield keeps pointer capture and Escape working above frames. */
export class WidthSplitter {
  private cancel?: () => void;
  private releasePending?: () => void;
  constructor(readonly node: HTMLElement, private readonly options: {
    value(): number; bounds(): readonly [number, number]; defaultValue: number; direction: 1 | -1 | (() => 1 | -1);
    preview(value: number): void; commit(value: number): void; end(): void;
  }) {
    node.tabIndex = 0; node.setAttribute('role', 'separator'); node.setAttribute('aria-orientation', 'vertical');
    node.addEventListener('pointerdown', this.start);
    node.addEventListener('keydown', this.key);
    node.addEventListener('dblclick', this.reset);
  }
  update(): void {
    const [min, max] = this.options.bounds();
    this.node.setAttribute('aria-valuemin', String(min)); this.node.setAttribute('aria-valuemax', String(max));
    this.node.setAttribute('aria-valuenow', String(Math.round(clamp(this.options.value(), min, max))));
  }
  private readonly reset = () => { const [min, max] = this.options.bounds(); this.options.commit(clamp(this.options.defaultValue, min, max)); };
  private readonly key = (event: KeyboardEvent) => {
    const [min, max] = this.options.bounds();
    const direction = typeof this.options.direction === 'function' ? this.options.direction() : this.options.direction;
    const value = event.key === 'Home' ? min : event.key === 'End' ? max : event.key === 'ArrowLeft' ? this.options.value() - 8 * direction : event.key === 'ArrowRight' ? this.options.value() + 8 * direction : null;
    if (value === null || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault(); this.options.commit(clamp(value, min, max));
  };
  private readonly start = (event: PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault(); this.cancel?.(); this.releasePending?.();
    const origin = this.options.value(), startX = event.clientX, id = event.pointerId;
    let value = origin, frame = 0;
    const shield = document.createElement('div'); shield.className = 'resize-shield'; document.body.append(shield);
    this.node.setPointerCapture(id); interaction(true);
    const apply = () => { frame = 0; this.options.preview(value); this.update(); };
    const direction = typeof this.options.direction === 'function' ? this.options.direction() : this.options.direction;
    const move = (e: PointerEvent) => { if (e.pointerId !== id) return; const [min, max] = this.options.bounds(); value = clamp(origin + (e.clientX - startX) * direction, min, max); if (!frame) frame = requestAnimationFrame(apply); };
    const finish = (cancel: boolean) => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', abort, true);
      window.removeEventListener('keydown', escape, true); this.node.removeEventListener('lostpointercapture', abort);
      this.cancel = undefined;
      const release = (event?: Event) => {
        if (event instanceof PointerEvent && event.pointerId !== id) return;
        window.removeEventListener('pointerup', release, true); this.node.removeEventListener('lostpointercapture', release);
        this.releasePending = undefined; if (this.node.hasPointerCapture(id)) this.node.releasePointerCapture(id);
      };
      // Keep inert capture until physical release. Releasing from Escape can
      // make WebKit swallow pointerup and misdirect the user's next click.
      if (cancel && this.node.hasPointerCapture(id)) {
        this.releasePending = release; window.addEventListener('pointerup', release, true); this.node.addEventListener('lostpointercapture', release);
      } else release();
      shield.remove(); interaction(false);
      // Preview belongs only to the live gesture. Cancellation restores the
      // latest authoritative layout rather than retaining an origin snapshot.
      try { if (!cancel) this.options.commit(value); }
      finally { this.options.end(); this.update(); }
    };
    const up = (e: PointerEvent) => { if (e.pointerId === id) { move(e); finish(false); } };
    const abort = (event?: Event) => { if (!(event instanceof PointerEvent) || event.pointerId === id) finish(true); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(true); } };
    this.cancel = abort; window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', abort, true);
    window.addEventListener('keydown', escape, true); this.node.addEventListener('lostpointercapture', abort);
  };
  dispose(): void { this.cancel?.(); this.releasePending?.(); this.node.removeEventListener('pointerdown', this.start); this.node.removeEventListener('keydown', this.key); this.node.removeEventListener('dblclick', this.reset); }
}
