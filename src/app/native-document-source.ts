import type { DocumentEntry } from '../domain/document';
import { assertReadRange } from '../domain/limits';
import type { ReaderError } from '../domain/errors';
import type { NativeClient } from '../native/client';
import type { AuthorizedRead, DocumentSource } from '../renderers/contracts';
import type { NativeResourceScope } from '../resources/scope';

export interface ResourceSource extends DocumentSource {
  scopeFor(readToken: string): NativeResourceScope | undefined;
}
export function nativeDocumentSource(client: NativeClient, diagnose: (error: ReaderError) => void): ResourceSource {
  const scopes = new Map<string, NativeResourceScope>();
  return {
    scopeFor: readToken => scopes.get(readToken),
    async open(entry: DocumentEntry, { generation, signal, historyVersion }): Promise<AuthorizedRead> {
      signal.throwIfAborted();
      const { NativeResourceScope } = await import('../resources/scope');
      signal.throwIfAborted();
      if (historyVersion !== undefined && !entry.registrationId) throw new Error('REGISTRATION_REQUIRED');
      const lease = historyVersion === undefined ? await client.beginRead(entry.id, generation)
        : await client.beginRead(entry.id, generation, { registrationId: entry.registrationId!, version: historyVersion });
      if (signal.aborted) { await client.endRead(lease.readToken); signal.throwIfAborted(); }
      const resources = new NativeResourceScope(client, lease.readToken, signal, error => { if (!signal.aborted) diagnose(error); });
      scopes.set(lease.readToken, resources);
      let disposal: Promise<void> | undefined;
      const dispose = (): Promise<void> => disposal ??= Promise.resolve().then(async () => {
        signal.removeEventListener('abort', onAbort);
        scopes.delete(lease.readToken);
        try { await resources.dispose(); } finally { await client.endRead(lease.readToken); }
      });
      const onAbort = () => { void dispose().catch(() => {}); };
      signal.addEventListener('abort', onAbort, { once: true });
      return {
        document: {
          ...lease,
          async readRange(offset, length, readSignal) {
            signal.throwIfAborted(); readSignal.throwIfAborted();
            assertReadRange(offset, length, lease.sizeBytes);
            const bytes = await client.readRange(lease.readToken, offset, length, readSignal);
            signal.throwIfAborted(); readSignal.throwIfAborted();
            return bytes;
          },
        },
        resources, dispose,
      };
    },
  };
}
