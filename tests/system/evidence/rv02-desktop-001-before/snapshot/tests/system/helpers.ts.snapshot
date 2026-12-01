import { vi } from 'vitest';
import type { OpenEventEnvelope, FullscreenState } from '../../src/native/desktop-client';
import { FullscreenCoordinator, type FullscreenTarget } from '../../src/app/fullscreen-coordinator';
import { readerError } from '../../src/domain/errors';

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void, reject!: (cause?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export async function ticks(): Promise<void> { for (let i = 0; i < 30; i++) await Promise.resolve(); }
export function envelope(sequence = 1): OpenEventEnvelope {
  return { eventId: `event-${sequence}`, sequence, origin: 'system', batch: {
    successes: [{ inputIndex: 0, document: { id: `doc-${sequence}`, fileRef: `ref-${sequence}`, registrationId: `owner-${sequence}`,
      displayName: '中文 % 🐈.md', displayPath: '/测试 path/中文 % 🐈.md', kind: 'markdown', language: null } }],
    failures: [{ inputIndex: 1, displayName: 'missing.md', error: readerError('NOT_FOUND', 'open') }],
  } };
}
export function nativeState(actual: boolean, operationId = '', confirmed = true): FullscreenState {
  return { operationId, actual, requested: actual, confirmed };
}
export function fullscreenFixture(initial: FullscreenTarget | null = { documentId: 'A', generation: 1, bufferRevision: 1 },
  timeouts: { transitionTimeoutMs?: number; queryTimeoutMs?: number } = {}) {
  let current = initial, actual = false, listener: (state: FullscreenState) => void = () => {}, operation = 0;
  const unlisten = vi.fn();
  const client = {
    onFullscreen: vi.fn(async (handler: typeof listener) => { listener = handler; return unlisten; }),
    getReaderFullscreenState: vi.fn(async () => nativeState(actual)),
    setReaderFullscreen: vi.fn(async (id: string, fullscreen: boolean) => { actual = fullscreen; return nativeState(fullscreen, id); }),
  };
  const workspace = {
    current: () => current,
    capture: vi.fn(() => ({ mode: 'source', selection: [2, 5], focus: 'editor', sidebar: true, outline: false, ratio: 0.42 })),
    showPreviewOnly: vi.fn(),
    ensurePreview: vi.fn(async (target: FullscreenTarget, _signal: AbortSignal) => target),
    activate: vi.fn(),
    captureAnchor: vi.fn(() => 'latest-anchor'),
    restore: vi.fn(async (_snapshot: unknown, _options: unknown) => {}),
    closeOverlays: vi.fn(),
  };
  const onState = vi.fn(), onError = vi.fn();
  const coordinator = new FullscreenCoordinator({ client, workspace, onState, onError, operationId: () => `native-${++operation}`, ...timeouts });
  return { coordinator, client, workspace, onState, onError, unlisten,
    current: (target: FullscreenTarget | null) => { current = target; },
    actual: (value: boolean) => { actual = value; },
    emit: (state: FullscreenState) => { actual = state.actual; listener(state); } };
}
