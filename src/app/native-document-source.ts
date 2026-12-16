import type { ReaderError } from '../domain/errors';
import type { NativeClient } from '../native/client';
import type { DocumentSource } from '../renderers/contracts';
import type { NativeResourceScope } from '../resources/scope';

export interface ResourceSource extends DocumentSource {
  scopeFor(readToken: string): NativeResourceScope | undefined;
}
export function nativeDocumentSource(client: NativeClient, diagnose: (error: ReaderError) => void): ResourceSource {
  const scopes = new Map<string, NativeResourceScope>();
  return {
    scopeFor: readToken => scopes.get(readToken),
    async open(entry, context) {
      context.signal.throwIfAborted();
      const { openNativeDocument } = await import('./open-native-document');
      return openNativeDocument(client, diagnose, scopes, entry, context);
    },
  };
}
