const splitKey = 'fast-file.reading.split-ratio';
let lastRatio = 0.5;
/** One application preference, independent of individual document/session positions. */
export function readSplitRatio(): number {
  try {
    const stored = localStorage.getItem(splitKey), ratio = stored === null ? NaN : Number(stored);
    return lastRatio = Number.isFinite(ratio) && ratio > 0 && ratio < 1 ? ratio : 0.5;
  } catch { return lastRatio; }
}
export function rememberSplitRatio(ratio: number): void {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return;
  lastRatio = ratio;
  try { localStorage.setItem(splitKey, String(ratio)); } catch { /* Reading remains available if storage is unavailable. */ }
}
