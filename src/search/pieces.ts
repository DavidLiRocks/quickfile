/** Binary lookup avoids an item-count × match-count scan on dense preview/PDF pages. */
export function textPieceAt<T extends { start: number; end: number }>(pieces: readonly T[], offset: number, end = false): T | undefined {
  let low = 0, high = pieces.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (end ? pieces[middle].end < offset : pieces[middle].end <= offset) low = middle + 1; else high = middle;
  }
  const piece = pieces[low];
  return piece && (end ? piece.start < offset && piece.end >= offset : piece.start <= offset && piece.end > offset) ? piece : undefined;
}
