import { describe, expect, it } from 'vitest';
import { assertDocumentSize, assertReadRange, documentKindForName, LIMITS } from '../../src/domain/limits';
import { ReaderFailure } from '../../src/domain/errors';

describe('document capacity boundaries', () => {
  it('classifies supported extensions without normalizing path identity', () => {
    expect(['a.PDF', 'a.md', 'a.MARKDOWN', 'a.htm', 'a.HTML'].map(documentKindForName))
      .toEqual(['pdf', 'markdown', 'markdown', 'html', 'html']);
    expect(documentKindForName('markdown')).toBeNull();
    expect(documentKindForName('a.docx')).toBeNull();
  });

  it.each([
    ['pdf', 100], ['markdown', 5], ['text', 5], ['code', 5], ['html', 200],
  ] as const)('accepts inclusive %s byte limit and rejects invalid/oversized counts', (kind, mib) => {
    const limit = mib * 1024 * 1024;
    expect(() => assertDocumentSize(kind, limit, 'capacity')).not.toThrow();
    expect(() => assertDocumentSize(kind, 0, 'capacity')).not.toThrow();
    for (const value of [limit + 1, -1, 1.5, NaN, Infinity]) {
      expect(() => assertDocumentSize(kind, value, 'capacity')).toThrow(ReaderFailure);
    }
  });

  it('checks range boundaries without unsafe offset+length addition', () => {
    expect(() => assertReadRange(10, 0, 10)).not.toThrow();
    expect(() => assertReadRange(0, LIMITS.readRangeBytes, LIMITS.pdfBytes)).not.toThrow();
    expect(() => assertReadRange(Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER)).not.toThrow();
    for (const args of [[0, LIMITS.readRangeBytes + 1, LIMITS.pdfBytes], [10, 1, 10],
      [Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER], [-1, 1, 10], [0.5, 1, 10], [0, NaN, 10]]) {
      expect(() => assertReadRange(args[0], args[1], args[2])).toThrow(ReaderFailure);
    }
  });
});
