import { uiText } from '../i18n/app';
import type { ReadingGroup } from '../domain/document';
import { interaction } from './layout';
import type { SidebarListModel } from './sidebar-list-model';
export interface MoveTarget { documentId: string; targetGroup: ReadingGroup; beforeId: string | null }
export class SidebarDrag {
  private cancel?: () => void;
  private clickCleanup?: () => void;
  active = false;
  constructor(private readonly list: HTMLElement, private readonly move: (target: MoveTarget) => void,
    private readonly reveal: (dragging: boolean) => void, private readonly geometry: { model: SidebarListModel; enabled?(): boolean; refresh(): void; fallbackFocus(): void }) { list.addEventListener('pointerdown', this.start); }
  private readonly start = (event: PointerEvent) => {
    const target = event.target as Element;
    const handle = target.closest<HTMLElement>('.doc-activate'), row = handle?.closest<HTMLElement>('[data-document-id]');
    if (this.geometry.enabled?.() === false || !row || !handle || event.button !== 0 || document.documentElement.classList.contains('qf-interacting')) return;
    event.preventDefault();
    this.cancel?.(); this.clickCleanup?.();
    const id = row.dataset.documentId!, originX = event.clientX, originY = event.clientY, pointerId = event.pointerId;
    const focus = document.activeElement as HTMLElement | null;
    let started = false, finished = false, x = originX, y = originY, destination: MoveTarget | null = null, frame = 0;
    const ghost = document.createElement('div'); ghost.className = 'document-drag-ghost';
    ghost.textContent = handle.querySelector('.filename-text')?.textContent ?? ''; ghost.setAttribute('aria-hidden', 'true');
    const line = document.createElement('div'); line.className = 'document-insertion-line';
    const calculate = () => {
      destination = null; line.hidden = true;
      const rect = this.list.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      const offset = y - rect.top + this.list.scrollTop;
      destination = this.geometry.model.beforeIdAt(offset, id);
      if (!destination) return;
      const top = rect.top + this.geometry.model.insertionOffset(destination) - this.list.scrollTop;
      line.style.cssText = `left:${rect.left + 4}px;top:${top - 1}px;width:${rect.width - 8}px`; line.hidden = false;
      ghost.dataset.targetGroup = destination.targetGroup;
      ghost.setAttribute('data-target-label', destination.targetGroup === 'pinned' ? uiText("sidebar.pinned") : uiText("sidebar.reading"));
    };
    const tick = () => {
      if (!started) return;
      if (this.geometry.model.offset(id) === null) { finish(true); return; }
      const rect = this.list.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right) {
        const delta = y < rect.top + 36 ? -Math.min(12, (rect.top + 36 - y) / 3) : y > rect.bottom - 36 ? Math.min(12, (y - rect.bottom + 36) / 3) : 0;
        if (delta) { this.list.scrollTop += delta; this.geometry.refresh(); }
      }
      calculate(); frame = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return; x = e.clientX; y = e.clientY;
      if (!started && Math.hypot(x - originX, y - originY) > 6) {
        started = this.active = true; this.list.setPointerCapture(pointerId); row.classList.add('drag-placeholder');
        this.reveal(true); interaction(true); document.body.append(ghost, line); frame = requestAnimationFrame(tick);
        // Pointer down may focus the row. A reorder preserves the previous focus owner.
        if (focus?.isConnected) focus.focus({ preventScroll: true }); else this.geometry.fallbackFocus();
      }
      if (started) { e.preventDefault(); ghost.style.left = `${x + 12}px`; ghost.style.top = `${y + 14}px`; calculate(); }
    };
    const suppressClick = (e: MouseEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const guardClick = (ended: boolean) => {
      this.clickCleanup?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer); window.removeEventListener('click', suppressClick, true);
        window.removeEventListener('pointerup', released, true); window.removeEventListener('pointercancel', released, true); window.removeEventListener('pointerdown', cleanup, true);
        this.clickCleanup = undefined;
      };
      const released = () => { timer = setTimeout(cleanup, 0); };
      this.clickCleanup = cleanup; window.addEventListener('click', suppressClick, true); window.addEventListener('pointerdown', cleanup, { capture: true, once: true });
      if (ended) released();
      else { window.addEventListener('pointerup', released, { capture: true, once: true }); window.addEventListener('pointercancel', released, { capture: true, once: true }); }
    };
    const finish = (cancel: boolean, ended = false) => {
      if (finished) return; finished = true;
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', abort, true);
      window.removeEventListener('keydown', escape, true); window.removeEventListener('blur', blur); this.list.removeEventListener('lostpointercapture', abort);
      this.cancel = undefined; this.active = false;
      if (started) {
        cancelAnimationFrame(frame); ghost.remove(); line.remove(); row.classList.remove('drag-placeholder');
        this.reveal(false); interaction(false);
        if (focus?.isConnected) focus.focus({ preventScroll: true }); else this.geometry.fallbackFocus();
        guardClick(ended);
        if (this.list.hasPointerCapture(pointerId)) this.list.releasePointerCapture(pointerId);
        if (!cancel && destination) this.move(destination);
      }
    };
    const up = (e: PointerEvent) => { if (e.pointerId === pointerId) { move(e); finish(false, true); } };
    const abort = (event?: Event) => { if (event instanceof PointerEvent && event.pointerId !== pointerId) return; finish(true, event?.type === 'pointercancel'); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(true); } };
    const blur = () => finish(true);
    window.addEventListener('blur', blur);
    this.cancel = abort; window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', abort, true);
    window.addEventListener('keydown', escape, true); this.list.addEventListener('lostpointercapture', abort);
  };
  stop(): void { this.cancel?.(); }
  dispose(): void { this.stop(); this.clickCleanup?.(); this.list.removeEventListener('pointerdown', this.start); }
}
