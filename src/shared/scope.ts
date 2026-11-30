export class DisposableScope {
  private cleanups: Array<() => void> = [];
  private disposed = false;
  own(cleanup: () => void): void { if (this.disposed) cleanup(); else this.cleanups.push(cleanup); }
  blob(blob: Blob): string { const url = URL.createObjectURL(blob); this.own(() => URL.revokeObjectURL(url)); return url; }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const errors: unknown[] = [];
    for (const cleanup of this.cleanups.reverse()) { try { cleanup(); } catch (e) { errors.push(e); } }
    this.cleanups = [];
    if (errors.length) console.error('Resource cleanup failed', errors.length);
  }
}
