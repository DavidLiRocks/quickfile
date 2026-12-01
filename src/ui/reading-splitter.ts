import { interaction } from './layout';

export const clampRatio = (value: number, width: number): number => {
  const available = Math.max(520, width - 1), min = 260 / available;
  return Math.max(min, Math.min(1 - min, Number.isFinite(value) ? value : 0.5));
};

/** A one-pixel layout separator with a six-pixel overlaid pointer target. */
export class ReadingSplitter {
  private cancel?: () => void;
  private releasePending?: () => void;
  constructor(readonly node: HTMLElement, private readonly options: {
    body: HTMLElement; value(): number; preview(ratio: number): void; commit(ratio: number): void;
  }) {
    node.tabIndex = 0; node.setAttribute('role', 'separator'); node.setAttribute('aria-orientation', 'vertical');
    node.setAttribute('aria-label', '调整源文与预览宽度');
    node.addEventListener('pointerdown', this.start); node.addEventListener('keydown', this.key); node.addEventListener('dblclick', this.reset);
  }
  update(ratio = this.options.value()): void {
    const min = clampRatio(0, this.options.body.clientWidth);
    this.node.setAttribute('aria-valuemin', String(Math.round(min * 100))); this.node.setAttribute('aria-valuemax', String(Math.round((1 - min) * 100)));
    this.node.setAttribute('aria-valuenow', String(Math.round(clampRatio(ratio, this.options.body.clientWidth) * 100)));
    this.node.setAttribute('aria-valuetext', `源文 ${Math.round(clampRatio(ratio, this.options.body.clientWidth) * 100)}%`);
  }
  cancelDrag(): void { this.cancel?.(); }
  private commit(value: number): void { this.options.commit(clampRatio(value, this.options.body.clientWidth)); this.update(); }
  private readonly reset = () => this.commit(0.5);
  private readonly key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = clampRatio(this.options.value(), this.options.body.clientWidth);
    const ratio = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : event.key === 'ArrowLeft' ? current - 0.02 : event.key === 'ArrowRight' ? current + 0.02 : null;
    if (ratio === null) return; event.preventDefault(); this.commit(ratio);
  };
  private readonly start = (event: PointerEvent) => {
    if (event.button !== 0 || this.node.hidden) return;
    event.preventDefault(); this.cancelDrag(); this.releasePending?.();
    const original = this.options.value(), start = clampRatio(original, this.options.body.clientWidth), startX = event.clientX, pointerId = event.pointerId;
    const available = Math.max(520, this.options.body.clientWidth - 1);
    let value = start, frame = 0, finished = false, moved = false;
    const shield = document.createElement('div'); shield.className = 'rw-resize-shield'; document.body.append(shield);
    try { this.node.setPointerCapture(pointerId); } catch { /* Window listeners and shield still cover synthetic/unsupported capture. */ }
    interaction(true);
    const apply = () => { frame = 0; this.options.preview(value); this.update(value); };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      moved ||= Math.abs(next.clientX - startX) > 0.5;
      value = clampRatio(start + (next.clientX - startX) / available, this.options.body.clientWidth);
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const finish = (cancel: boolean) => {
      if (finished) return; finished = true;
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', abort, true);
      window.removeEventListener('keydown', escape, true); this.node.removeEventListener('lostpointercapture', lost);
      this.cancel = undefined;
      const release = (next?: Event) => {
        if (next instanceof PointerEvent && next.pointerId !== pointerId) return;
        window.removeEventListener('pointerup', release, true); window.removeEventListener('pointercancel', release, true); this.node.removeEventListener('lostpointercapture', release);
        if (this.releasePending === release) this.releasePending = undefined;
        if (this.node.hasPointerCapture(pointerId)) this.node.releasePointerCapture(pointerId);
      };
      // Cancel layout immediately, but keep inert capture until physical up.
      // Releasing from Escape misdirects WebKit's next ordinary button click.
      if (cancel && this.node.hasPointerCapture(pointerId)) {
        this.releasePending = release; window.addEventListener('pointerup', release, true); window.addEventListener('pointercancel', release, true); this.node.addEventListener('lostpointercapture', release);
      } else release();
      shield.remove(); interaction(false);
      const restored = cancel || !moved;
      this.options.preview(restored ? original : value); if (!restored) this.options.commit(value); this.update(restored ? original : value);
    };
    const up = (next: PointerEvent) => { if (next.pointerId === pointerId) { move(next); finish(false); } };
    const abort = (next: PointerEvent) => { if (next.pointerId === pointerId) finish(true); };
    const lost = () => finish(true);
    const escape = (next: KeyboardEvent) => { if (next.key === 'Escape') { next.preventDefault(); next.stopImmediatePropagation(); finish(true); } };
    this.cancel = () => finish(true);
    window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', abort, true);
    window.addEventListener('keydown', escape, true); this.node.addEventListener('lostpointercapture', lost);
  };
  dispose(): void {
    this.cancelDrag(); this.releasePending?.(); this.node.removeEventListener('pointerdown', this.start); this.node.removeEventListener('keydown', this.key); this.node.removeEventListener('dblclick', this.reset);
  }
}
