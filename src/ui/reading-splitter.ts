import { appI18n, uiText } from '../i18n/app';
import { interaction } from './layout';
import type { SplitPreference } from '../contracts/v03';
import { copySplit } from './reading-preferences';

export const clampRatio = (value: number, width: number): number => {
  const available = Math.max(520, width - 1), min = 260 / available;
  return Math.max(min, Math.min(1 - min, Number.isFinite(value) ? value : 0.5));
};

export function effectiveSplitRatio(value: SplitPreference, width: number): number {
  return value.mode === 'minimum' ? clampRatio(0, width) : clampRatio(value.sourceRatio, width);
}
const ratioPreference = (ratio: number): SplitPreference => ({ mode: 'ratio', sourceRatio: ratio });

/** A one-pixel layout separator with a six-pixel overlaid pointer target. */
export class ReadingSplitter {
  private cancel?: () => void;
  private releasePending?: () => void;
  private readonly unlocale: () => void;
  constructor(readonly node: HTMLElement, private readonly options: {
    body: HTMLElement; value(): SplitPreference; preview(value: SplitPreference): void; commit(value: SplitPreference): void; end?(): void;
  }) {
    node.tabIndex = 0; node.setAttribute('role', 'separator'); node.setAttribute('aria-orientation', 'vertical');
    node.setAttribute('aria-label', uiText("split.resize"));
    node.addEventListener('pointerdown', this.start); node.addEventListener('keydown', this.key); node.addEventListener('dblclick', this.reset);
    this.unlocale = appI18n.subscribe(() => { node.setAttribute('aria-label', uiText('split.resize')); this.update(); });
  }
  update(value = this.options.value()): void {
    const ratio = effectiveSplitRatio(value, this.options.body.clientWidth);
    const min = clampRatio(0, this.options.body.clientWidth);
    this.node.setAttribute('aria-valuemin', String(Math.round(min * 100))); this.node.setAttribute('aria-valuemax', String(Math.round((1 - min) * 100)));
    this.node.setAttribute('aria-valuenow', String(Math.round(clampRatio(ratio, this.options.body.clientWidth) * 100)));
    this.node.setAttribute('aria-valuetext', uiText('split.value', { percent: Math.round(clampRatio(ratio, this.options.body.clientWidth) * 100) }));
  }
  cancelDrag(): void { this.cancel?.(); }
  private commit(value: SplitPreference): void { this.options.commit(copySplit(value)); this.update(); }
  private readonly reset = () => this.commit({ mode: 'minimum' });
  private readonly key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const current = effectiveSplitRatio(this.options.value(), this.options.body.clientWidth);
    const ratio = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : event.key === 'ArrowLeft' ? current - 0.02 : event.key === 'ArrowRight' ? current + 0.02 : null;
    if (ratio === null) return; event.preventDefault(); this.commit(event.key === 'Home' ? { mode: 'minimum' } : ratioPreference(clampRatio(ratio, this.options.body.clientWidth)));
  };
  private readonly start = (event: PointerEvent) => {
    if (event.button !== 0 || this.node.hidden) return;
    event.preventDefault(); this.cancelDrag(); this.releasePending?.();
    const original = copySplit(this.options.value()), start = effectiveSplitRatio(original, this.options.body.clientWidth), startX = event.clientX, pointerId = event.pointerId;
    const available = Math.max(520, this.options.body.clientWidth - 1);
    let value = start, frame = 0, finished = false, moved = false;
    const shield = document.createElement('div'); shield.className = 'rw-resize-shield'; document.body.append(shield);
    try { this.node.setPointerCapture(pointerId); } catch { /* Window listeners and shield still cover synthetic/unsupported capture. */ }
    interaction(true);
    const apply = () => { frame = 0; this.options.preview(ratioPreference(value)); this.update(ratioPreference(value)); };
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
      this.options.preview(restored ? original : ratioPreference(value)); if (!restored) this.options.commit(ratioPreference(value)); this.update(restored ? original : ratioPreference(value)); this.options.end?.();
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
    this.unlocale(); this.cancelDrag(); this.releasePending?.(); this.node.removeEventListener('pointerdown', this.start); this.node.removeEventListener('keydown', this.key); this.node.removeEventListener('dblclick', this.reset);
  }
}
