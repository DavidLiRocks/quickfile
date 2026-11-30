import type { Pane } from '../../domain/document';

export interface ScrollWrite { sequence: number; epoch: number; top: number }
/** Browser scroll events may be trusted even after JS writes. Input intent owns takeover. */
export class ScrollCoordinator {
  driver: Pane = 'source';
  enabled = true;
  intentEpoch = 0;
  navigationEpoch = 0;
  private sequence = 0;
  private writes: Partial<Record<Pane, ScrollWrite>> = {};
  private last: Record<Pane, number> = { source: 0, preview: 0 };
  intent(pane: Pane): void { this.driver = pane; this.intentEpoch++; this.writes = {}; }
  navigation(): void { this.navigationEpoch++; this.intentEpoch++; this.writes = {}; }
  write(pane: Pane, top: number): void {
    this.writes[pane] = { sequence: ++this.sequence, epoch: this.intentEpoch, top };
    this.last[pane] = top;
  }
  onScroll(pane: Pane, top: number): boolean {
    const write = this.writes[pane];
    const changed = Math.abs(top - this.last[pane]) > 0.5;
    this.last[pane] = top;
    if (write && write.epoch === this.intentEpoch && Math.abs(top - write.top) <= 1) return false;
    delete this.writes[pane];
    // Horizontal-only events and passive layout movement must not take the driver.
    return changed && this.enabled && pane === this.driver;
  }
  setEnabled(enabled: boolean): void { this.enabled = enabled; this.writes = {}; }
}
