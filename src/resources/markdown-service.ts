import { resourceAuthorityToken } from '../renderers/contracts';
import type { RegisteredDocument } from '../domain/document';
import { readerError, ReaderFailure } from '../domain/errors';
import type { NativeClient } from '../native/client';
import type { MarkdownResourceService } from '../renderers/markdown/services';
import type { ResourceSource } from '../app/native-document-source';

export function markdownResourceService(client: NativeClient, source: ResourceSource,
  open: (document: RegisteredDocument) => void): MarkdownResourceService {
  const commands = new Map<string, { readToken: string; linkId: string; kind: 'local' | 'external' }>();
  return {
    async image(document, relative, signal) {
      signal.throwIfAborted();
      const scope = source.scopeFor(resourceAuthorityToken(document));
      if (!scope) throw new ReaderFailure(readerError('TOKEN_EXPIRED', 'markdown-image', { scope: 'resource' }));
      return scope.acquireImage(relative, signal);
    },
    async link(document, reference, signal) {
      signal.throwIfAborted();
      const link = await client.registerLink(resourceAuthorityToken(document), reference);
      signal.throwIfAborted();
      const commandId = crypto.randomUUID();
      commands.set(commandId, { readToken: resourceAuthorityToken(document), ...link });
      return { commandId, dispose: () => { commands.delete(commandId); } };
    },
    async activate(commandId, signal) {
      signal.throwIfAborted();
      const command = commands.get(commandId);
      if (!command) throw new ReaderFailure(readerError('TOKEN_EXPIRED', 'markdown-link'));
      const gestureId = await client.issueLinkGesture(command.readToken, command.linkId);
      signal.throwIfAborted();
      if (command.kind === 'local') {
        const document = await client.resolveDocumentLink(command.readToken, command.linkId, gestureId);
        signal.throwIfAborted(); open(document);
      } else await client.openExternalLink(command.readToken, command.linkId, gestureId);
    },
  };
}
