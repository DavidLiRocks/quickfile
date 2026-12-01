import { expect, it, vi } from 'vitest';
import { createNativeHtmlLinkIntentService, createNativeHtmlResourceService } from '../../src/renderers/html/services';
import { createHtmlAdapter } from '../../src/renderers/html/adapter';
import type { RenderContext, ResourceScope, TextPreviewInput } from '../../src/renderers/contracts';

const authority = Object.freeze({ documentId: 'draft', resourceScopeToken: 'native-open-document-resources-result' });
it('uses the genuine independent authority for passive resources and link gestures without constructing a content lease', async () => {
  const bytes = new TextEncoder().encode('p{color:red}');
  const resolveResource = vi.fn(async () => ({ resourceId: 'style', resourceToken: 'binary-resource', mime: 'text/css', role: 'style' as const, sizeBytes: bytes.length }));
  const readResource = vi.fn(async (_token: string, offset: number, length: number) => bytes.slice(offset, offset + length).buffer);
  const resources = createNativeHtmlResourceService({ resolveResource, readResource });
  expect(new TextDecoder().decode((await resources.read(authority, 'draft.css', null, new AbortController().signal)).bytes)).toBe('p{color:red}');
  expect(resolveResource).toHaveBeenCalledWith(authority.resourceScopeToken, 'draft.css', null);
  expect(readResource.mock.calls[0][0]).toBe('binary-resource'); expect('readToken' in authority).toBe(false); expect('readRange' in authority).toBe(false);
  const registerLink = vi.fn(async () => ({ linkId: 'registered', kind: 'external' as const })), issueLinkGesture = vi.fn(async () => 'trusted-gesture'), openExternalLink = vi.fn(async () => {});
  const links = createNativeHtmlLinkIntentService({ registerLink, issueLinkGesture, openExternalLink, resolveDocumentLink: vi.fn() }, vi.fn());
  const lease = await links.register(authority, 'https://example.com', new AbortController().signal);
  expect(openExternalLink).not.toHaveBeenCalled(); await links.activate(lease.commandId, new AbortController().signal);
  expect(registerLink).toHaveBeenCalledWith(authority.resourceScopeToken, 'https://example.com');
  expect(openExternalLink).toHaveBeenCalledWith(authority.resourceScopeToken, 'registered', 'trusted-gesture'); await lease.dispose();
});
it('passes exact current logical snapshot bytes to HTML parsing, independent of disk content', async () => {
  let parsed = '';
  const scope: ResourceScope = { own() {}, async dispose() {} }, context: RenderContext = { documentId: 'draft', generation: 4, signal: new AbortController().signal, resources: scope, publish() {} };
  const input: TextPreviewInput = { snapshot: { documentId: 'draft', kind: 'html', language: null, bufferRevision: 7, text: '<p>unsaved 中文\ncontent</p>' }, stamp: { documentId: 'draft', rendererGeneration: 4, bufferRevision: 7, requestId: 'current-request' }, resourceScopeToken: authority.resourceScopeToken };
  const dispose = vi.fn();
  const adapter = createHtmlAdapter({ createParser: () => ({ async parse(bytes) { parsed = new TextDecoder().decode(bytes); return { html: '<html><head></head><body></body></html>', outline: [], links: [], anchors: [], diagnostics: [], nodes: 3, resourceBytes: 0 }; }, dispose }) });
  await adapter.prepareText(input, context); expect(parsed).toBe(input.snapshot.text); expect(dispose).toHaveBeenCalledOnce(); await adapter.dispose();
});
