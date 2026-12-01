import type { ReadingGroup } from '../domain/document';
import { interaction } from './layout';
export interface MoveTarget { documentId: string; targetGroup: ReadingGroup; beforeId: string | null }
export class SidebarDrag {
  private cancel?: () => void;
  private clickCleanup?: () => void;
  active = false;
  constructor(private readonly list: HTMLElement, private readonly move: (target: MoveTarget) => void,
    private readonly reveal: (dragging: boolean) => void) { list.addEventListener('pointerdown', this.start); }
  private readonly start = (event: PointerEvent) => {
    const target = event.target as Element;
    const handle = target.closest<HTMLElement>('.doc-activate'), row = handle?.closest<HTMLElement>('[data-document-id]');
    if (!row || !handle || event.button !== 0) return;
    event.preventDefault();
    this.cancel?.(); this.clickCleanup?.();
    const id = row.dataset.documentId!, originX = event.clientX, originY = event.clientY, pointerId = event.pointerId;
    const focus = document.activeElement as HTMLElement | null;
    let started = false, x = originX, y = originY, destination: MoveTarget | null = null, frame = 0;
    const ghost = document.createElement('div'); ghost.className = 'document-drag-ghost';
    ghost.textContent = handle.querySelector('.filename-text')?.textContent ?? ''; ghost.setAttribute('aria-hidden', 'true');
    const line = document.createElement('div'); line.className = 'document-insertion-line';
    const calculate = () => {
      destination = null; line.hidden = true;
      const rect = this.list.getBoundingClientRect();
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      for (const group of this.list.querySelectorAll<HTMLElement>('[data-reading-group]')) {
        const bounds = group.getBoundingClientRect(); if (y < bounds.top || y > bounds.bottom) continue;
        const rows = [...group.querySelectorAll<HTMLElement>('.doc-row')].filter(candidate => candidate !== row);
        const before = rows.find(candidate => y < candidate.getBoundingClientRect().top + candidate.offsetHeight / 2);
        destination = { documentId: id, targetGroup: group.dataset.readingGroup as ReadingGroup, beforeId: before?.dataset.documentId ?? null };
        const last = rows.at(-1)?.getBoundingClientRect();
        const top = before?.getBoundingClientRect().top ?? (last?.bottom ?? bounds.bottom - 12);
        line.style.cssText = `left:${bounds.left + 4}px;top:${top - 1}px;width:${bounds.width - 8}px`; line.hidden = false;
        ghost.dataset.targetGroup = destination.targetGroup; ghost.setAttribute('data-target-label', destination.targetGroup === 'pinned' ? '固定阅读' : '阅读列表'); break;
      }
    };
    const tick = () => {
      if (!started) return;
      const rect = this.list.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right) {
        const delta = y < rect.top + 36 ? -Math.min(12, (rect.top + 36 - y) / 3) : y > rect.bottom - 36 ? Math.min(12, (y - rect.bottom + 36) / 3) : 0;
        if (delta) this.list.scrollTop += delta;
      }
      calculate(); frame = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return; x = e.clientX; y = e.clientY;
      if (!started && Math.hypot(x - originX, y - originY) > 6) {
        started = this.active = true; handle.setPointerCapture(pointerId); row.classList.add('drag-placeholder');
        this.reveal(true); interaction(true); document.body.append(ghost, line); frame = requestAnimationFrame(tick);
        // Pointer down may focus the row. A reorder preserves the previous focus owner.
        if (focus?.isConnected) focus.focus({ preventScroll: true });
      }
      if (started) { e.preventDefault(); ghost.style.left = `${x + 12}px`; ghost.style.top = `${y + 14}px`; calculate(); }
    };
    const suppressClick = (e: MouseEvent) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const guardClick = (ended: boolean) => {
      this.clickCleanup?.();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer); window.removeEventListener('click', suppressClick, true);
        window.removeEventListener('pointerup', released, true); window.removeEventListener('pointercancel', released, true);
        this.clickCleanup = undefined;
      };
      const released = () => { timer = setTimeout(cleanup, 0); };
      this.clickCleanup = cleanup; window.addEventListener('click', suppressClick, true);
      if (ended) released();
      else { window.addEventListener('pointerup', released, { capture: true, once: true }); window.addEventListener('pointercancel', released, { capture: true, once: true }); }
    };
    const finish = (cancel: boolean, ended = false) => {
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', abort, true);
      window.removeEventListener('keydown', escape, true); handle.removeEventListener('lostpointercapture', abort);
      this.cancel = undefined; this.active = false;
      if (started) {
        cancelAnimationFrame(frame); ghost.remove(); line.remove(); row.classList.remove('drag-placeholder');
        this.reveal(false); interaction(false);
        if (focus?.isConnected) focus.focus({ preventScroll: true });
        guardClick(ended);
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
        if (!cancel && destination) this.move(destination);
      }
    };
    const up = (e: PointerEvent) => { if (e.pointerId === pointerId) { move(e); finish(false, true); } };
    const abort = (event?: Event) => { if (event instanceof PointerEvent && event.pointerId !== pointerId) return; finish(true, event?.type === 'pointercancel'); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(true); } };
    this.cancel = abort; window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', abort, true);
    window.addEventListener('keydown', escape, true); handle.addEventListener('lostpointercapture', abort);
  };
  dispose(): void { this.cancel?.(); this.clickCleanup?.(); this.list.removeEventListener('pointerdown', this.start); }
}
