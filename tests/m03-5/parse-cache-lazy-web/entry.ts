import { createTextProductRendererFactory } from '../../../src/app/text-product-renderers';
import type { MarkdownAdapter } from '../../../src/renderers/markdown/adapter';
import type { ParsedMarkdown } from '../../../src/renderers/markdown/model';
import type { RenderContext } from '../../../src/renderers/contracts';
const factory = createTextProductRendererFactory({ client: {
  async resolveResource() { throw Error('unused'); }, async readResource() { throw Error('unused'); }, async registerLink() { return { linkId: 'x', kind: 'local' }; }, async issueLinkGesture() { return 'x'; }, async resolveDocumentLink() { throw Error('unused'); }, async openExternalLink() {},
} });
const abort = new AbortController(), tasks: (() => void | Promise<void>)[] = [];
let run = 0, created = 0, terminated = 0, firstParsed: ParsedMarkdown | undefined;
const WorkerType = window.Worker;
window.Worker = class extends WorkerType { constructor(...args: ConstructorParameters<typeof Worker>) { super(...args); created++; } terminate() { terminated++; super.terminate(); } };
const harness = {
  result: null as unknown,
  start() { this.result = null; void (async () => {
    const generation = ++run, context: RenderContext = { documentId: 'lazy-doc', generation, signal: abort.signal, resources: { own(fn) { tasks.push(fn); }, async dispose() { await Promise.all(tasks.splice(0).map(fn => fn())); } }, publish() {} };
    const adapter = await factory('markdown', context);
    await adapter.prepareText({ snapshot: { documentId: 'lazy-doc', bufferRevision: 0, baseVersion: 'lazy-base', kind: 'markdown', language: null, text: '# Lazy current\nbody' }, resourceScopeToken: `lease-${generation}`, stamp: { documentId: 'lazy-doc', rendererGeneration: generation, bufferRevision: 0, requestId: String(generation) } }, context);
    const parsed = (adapter as MarkdownAdapter as unknown as { parsed: ParsedMarkdown }).parsed, same = firstParsed ? firstParsed === parsed : null; firstParsed ??= parsed;
    const root = document.querySelector<HTMLElement>('#root')!; await adapter.mount(root);
    const readable = root.textContent?.includes('Lazy current'); await adapter.dispose(); await context.resources.dispose(); root.replaceChildren();
    return { status: 'passed', generation, samePrivateGraph: same, readable, created, terminated };
  })().then(value => { this.result = value; }, cause => { this.result = { status: 'rejected', name: cause.name, message: cause.message, created, terminated }; }); },
  abort() { abort.abort(); }, dispose() { factory.dispose?.(); },
};
declare global { interface Window { parseCacheLazy: typeof harness } }
window.parseCacheLazy = harness;
