import '../../src/style.css';
import { AppController } from '../../src/app/controller';
import { RendererRegistry } from '../../src/app/renderer-registry';
import { nativeDocumentSource } from '../../src/app/native-document-source';
import { registerProductRenderers } from '../../src/app/product-renderers';
import { defaultLayout, type RegisteredDocument } from '../../src/domain/document';
import type { NativeClient, ReadLease } from '../../src/native/client';
import type { SessionSnapshot } from '../../src/session/schema';
import { AC46_LIMITS_MARKDOWN, AC46_TIMEOUT_MARKDOWN } from '../../src/testing/diagram-limit-inputs';

// Product controller/factories/observer with fixture-only byte IO. This headless
// layer never claims native file authorization or WKWebView evidence.
const documents: RegisteredDocument[] = ['limits', 'timeout', 'plain'].map(id => ({ id, fileRef: `fixture-${id}`, kind: 'markdown', displayName: `${id}.md`, displayPath: `${id}.md` }));
const bodies = new Map([['limits', AC46_LIMITS_MARKDOWN], ['timeout', AC46_TIMEOUT_MARKDOWN], ['plain', '# Plain after limits\n\nReadable text.\n']].map(([id, value]) => [id, new TextEncoder().encode(value)]));
const leases = new Map<string, ReadLease>();
let saved: SessionSnapshot = { schemaVersion: 2, revision: 0, order: { pinnedIds: [], readingIds: [] }, documents: [], activeDocumentId: null, layout: defaultLayout() };
const client = {
  async restoreSession() { return { snapshot: saved, references: [] }; },
  async saveSession(snapshot: SessionSnapshot) { saved = structuredClone(snapshot); return { committedRevision: snapshot.revision }; },
  async beginRead(documentId: string, generation: number) {
    const lease = { documentId, generation, kind: 'markdown' as const, readToken: crypto.randomUUID(), sizeBytes: bodies.get(documentId)!.length, modifiedMs: 1, resourceRootLabel: 'Fixture' };
    leases.set(lease.readToken, lease); return lease;
  },
  async readRange(token: string, offset: number, length: number) { return bodies.get(leases.get(token)!.documentId)!.slice(offset, offset + length).buffer; },
  async endRead(token: string) { leases.delete(token); }, async releaseDocument() {},
  async setWindowSize() {}, async onDrop() { return () => {}; }, async onClose() { return () => {}; }, async onCommand() { return () => {}; },
} as unknown as NativeClient;
const source = nativeDocumentSource(client, error => app.shell.showError(error));
const registry = new RendererRegistry(), app = new AppController(document.querySelector<HTMLElement>('#app')!, client, registry, source);
const observer = __FAST_FILE_ACCEPTANCE__ ? (await import('../../src/testing/acceptance-observer')).createAcceptanceObserver() : undefined;
registerProductRenderers(registry, client, source, app.commands, context => app.isInteractive(context.documentId, context.generation), observer);
await app.initialize();
window.diagramLimitsFixture = {
  ready: true,
  open(id: string) { return app.acceptBatch({ successes: [{ inputIndex: 0, document: documents.find(document => document.id === id)! }], failures: [] }); },
  async dispose() { await app.dispose(); },
};
declare global {
  interface Window {
    diagramLimitsFixture: { ready: boolean; open(id: string): Promise<void>; dispose(): Promise<void> };
    __FAST_FILE_ACCEPTANCE_PROBE__: {
      output(blockId: string): import('../../src/renderers/diagrams/service').DiagramCommittedOutput | null;
      snapshot(): { retainedBytes: number; outputs: number; maxActive: number; runs: { documentId: string; generation: number; active: number; pending: number }[];
        diagramFaults: ReturnType<ReturnType<typeof import('../../src/testing/acceptance-diagram-faults').createAcceptanceDiagramFaults>['snapshot']> };
    };
  }
}
