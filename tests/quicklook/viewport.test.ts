import { describe, expect, it } from 'vitest';
import { isFullPreview } from '../../src/quicklook/viewport';

describe('Quick Look viewport admission', () => {
  it('requires both full panel dimensions, including fractional boundaries', () => {
    for (const [width, height, full] of [
      [320, 600, false], [900, 300, false], [535.99, 700, false], [900, 399.99, false],
      [536, 400, true], [900, 700, true], [0, 0, false], [-1, 700, false],
      [Infinity, 700, false], [900, NaN, false],
    ] as const) expect(isFullPreview(width, height)).toBe(full);
  });
});
