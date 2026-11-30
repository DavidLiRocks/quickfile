import { createDocumentState, reduceDocumentState, type DocumentState } from '../../src/app/document-store';
import type { DocumentEntry, DocumentKind, RegisteredDocument } from '../../src/domain/document';

export function registration(id: string, kind: DocumentKind = 'markdown'): RegisteredDocument {
  return { id, kind, fileRef: 'ref-' + id, displayName: id + '.md', displayPath: '/sample/' + id + '.md' };
}

export function register(ids: readonly string[], state = createDocumentState(), at = 100): DocumentState {
  return reduceDocumentState(state, { type: 'REGISTER_BATCH', at,
    batch: { successes: ids.map((id, inputIndex) => ({ inputIndex, document: registration(id) })), failures: [] } });
}

export function entry(id: string): DocumentEntry { return register([id]).documents[0]; }

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (cause?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

export async function ticks(): Promise<void> {
  for (let i = 0; i < 16; i++) await Promise.resolve();
}
