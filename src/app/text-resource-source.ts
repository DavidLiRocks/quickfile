import type { DocumentEntry } from '../domain/document';
import { readerError, ReaderFailure, type ReaderError } from '../domain/errors';
import type { NativeClient } from '../native/client';
import type { TextNativeClient } from '../native/text-client';
import type { NativeResourceScope } from '../resources/scope';

export interface TextResourceLease {
  readonly resourceScopeToken: string;
  readonly resources: NativeResourceScope;
  dispose(): Promise<void>;
}

/** Independent resource authority survives content saves. Caller clears the preview before disposal. */
export function textResourceSource(client: NativeClient, text: TextNativeClient, diagnose: (error: ReaderError) => void) {
  return {
    async open(entry: DocumentEntry, generation: number, signal: AbortSignal): Promise<TextResourceLease> {
      signal.throwIfAborted();
      if (!entry.registrationId) throw new Error('REGISTRATION_REQUIRED');
      const { NativeResourceScope } = await import('../resources/scope');
      signal.throwIfAborted();
      const lease = await text.openResources({ documentId: entry.id, registrationId: entry.registrationId }, generation);
      let resources: NativeResourceScope | undefined, disposal: Promise<void> | undefined;
      const dispose = () => disposal ??= Promise.resolve().then(async () => {
        try { await resources?.dispose(); }
        finally { if (typeof lease.resourceScopeToken === 'string' && lease.resourceScopeToken) await text.closeResources(lease.resourceScopeToken); }
      });
      try {
        signal.throwIfAborted();
        if (lease.documentId !== entry.id || lease.generation !== generation || !lease.resourceScopeToken) {
          throw new ReaderFailure(readerError('READ_CONTRACT', 'text-resources'));
        }
        resources = new NativeResourceScope(client, lease.resourceScopeToken, signal, diagnose);
        return { resourceScopeToken: lease.resourceScopeToken, resources, dispose };
      } catch (cause) {
        try { await dispose(); }
        catch (cleanup) { throw new AggregateError([cause, cleanup], 'RESOURCE_OPEN_CLEANUP_FAILED', { cause: cleanup }); }
        throw cause;
      }
    },
  };
}
