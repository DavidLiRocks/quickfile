import { describe, expect, it, vi } from 'vitest';
import { DiagnosticStore, type Diagnostic, type DiagnosticIdentity } from '../../src/app/diagnostic-store';
import { clampRatio } from '../../src/ui/reading-splitter';

const stamp = (bufferRevision = 1, generation = 1, requestId = 'a'): DiagnosticIdentity => ({ documentId: 'a', category: 'parse', bufferRevision, generation, requestId });
const issue = (extra: Partial<Diagnostic> = {}): Diagnostic => ({ ...stamp(), code: 'SYNTAX', severity: 'error', message: 'Invalid input', location: { line: 2, column: 3 }, ...extra });
describe('DiagnosticStore versioned document channels', () => {
  it('deduplicates the same location but keeps separate locations and documents', () => {
    const store = new DiagnosticStore(); store.begin(stamp());
    store.add(issue()); store.add(issue()); store.add(issue({ operationId: 'retry-operation' })); store.add(issue({ location: { line: 3 } }));
    store.add(issue({ documentId: 'b' })); store.add(issue({ documentId: null }));
    expect(store.list('a')).toHaveLength(2); expect(store.list('a')[0].occurrences).toBe(3);
    expect(store.list('b')).toHaveLength(1); expect(store.list(null)).toHaveLength(1);
    expect(Object.isFrozen(store.list('a')[0])).toBe(true);
  });
  it('replaces new preview issues without erasing a background save failure', () => {
    const store = new DiagnosticStore(); store.add(issue());
    store.add(issue({ category: 'save', documentId: 'background', bufferRevision: undefined, generation: undefined, requestId: undefined, code: 'SAVE_FAILED' }));
    store.add(issue({ category: 'save', bufferRevision: undefined, generation: undefined, requestId: undefined, code: 'SAVE_CONFLICT' }));
    expect(store.replace({ ...stamp(2, 1, 'b'), diagnostics: [issue({ bufferRevision: 2, requestId: 'b', code: 'NEW' })] })).toBe(true);
    expect(store.list('a').map(i => i.code)).toEqual(['NEW', 'SAVE_CONFLICT']);
    expect(store.list('background')[0].code).toBe('SAVE_FAILED');
    store.clear('a', 'save'); expect(store.list('a').map(i => i.code)).toEqual(['NEW']);
  });
  it('rejects old revisions/generations and same-version requests until announced', () => {
    const store = new DiagnosticStore(); store.begin(stamp(2, 3, 'latest')); store.add(issue({ ...stamp(2, 3, 'latest') }));
    expect(store.add(issue({ ...stamp(1, 3, 'old') }))).toBe(false);
    expect(store.begin(stamp(3, 2, 'old-generation'))).toBe(false);
    expect(store.replace({ ...stamp(2, 3, 'retry'), diagnostics: [] })).toBe(false);
    expect(store.begin(stamp(2, 3, 'retry'))).toBe(true);
    expect(store.add(issue({ ...stamp(2, 3, 'latest') }))).toBe(false);
    expect(store.replace({ ...stamp(2, 3, 'retry'), diagnostics: [issue({ ...stamp(2, 3, 'retry'), code: 'RETRY' })] })).toBe(true);
    expect(store.list('a').map(i => i.code)).toEqual(['RETRY']);
  });
  it('commits a clean parse batch, merges duplicate batch issues, and rejects malformed batches atomically', () => {
    const store = new DiagnosticStore(); store.replace({ ...stamp(), diagnostics: [issue(), issue()] });
    expect(store.list('a')[0].occurrences).toBe(2);
    expect(store.replace({ ...stamp(2), diagnostics: [issue({ documentId: 'wrong' })] })).toBe(false);
    expect(store.list('a')).toHaveLength(1);
    store.replace({ ...stamp(2), diagnostics: [] }); expect(store.list('a')).toHaveLength(0);
    expect(store.add(issue())).toBe(false);
    expect(store.begin(stamp(NaN))).toBe(false);
  });
  it('isolates observers and honors unsubscribe', () => {
    const store = new DiagnosticStore(), listener = vi.fn(); store.subscribe(() => { throw new Error('observer'); });
    const unsubscribe = store.subscribe(listener); expect(store.add(issue())).toBe(true); expect(listener).toHaveBeenCalledWith('a');
    unsubscribe(); store.clear('a'); expect(listener).toHaveBeenCalledTimes(1);
  });
});
describe('one-pixel split bounds', () => {
  it('preserves 260px on both sides and clamps only effective layout', () => {
    expect(clampRatio(0, 521)).toBe(.5); expect(clampRatio(1, 521)).toBe(.5);
    expect(clampRatio(0, 1001)).toBe(.26); expect(clampRatio(1, 1001)).toBe(.74);
    expect(clampRatio(.6, 1001)).toBe(.6); expect(clampRatio(NaN, 1001)).toBe(.5);
  });
});
