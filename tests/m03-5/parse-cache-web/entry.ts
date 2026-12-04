import { MarkdownAdapter } from '../../../src/renderers/markdown/adapter';
import { MarkdownParseResultCache, parseResultKey } from '../../../src/renderers/markdown/parse-result-cache';
import { BufferStore } from '../../../src/editor/buffers';
import type { ParsedMarkdown, MarkdownParseService } from '../../../src/renderers/markdown/model';
import type { RenderContext, RendererEvent, TextPreviewInput, ResourceScope } from '../../../src/renderers/contracts';
import { defaultViewState, type DocumentEntry } from '../../../src/domain/document';
import { createTextProductRendererFactory } from '../../../src/app/text-product-renderers';
import { TextPreviewHost } from '../../../src/app/text-preview-host';
import originalMarkdown from '../../fixtures/preview-regressions/chatkit-direct.md?raw';

const check = (value: unknown, label: string) => { if (!value) throw Error(label); };
const frames = async () => { for (let i = 0; i < 3; i++) await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); };
const text = '# Heading\n![pixel](pixel.png)\n[link](other.md)\n```mermaid\ngraph TD;A-->B\n```';
const buffers = new BufferStore(); buffers.open({ documentId: 'doc', kind: 'markdown', bytes: new TextEncoder().encode(text), baseVersion: 'base0', writable: true });
const model = (source = text): ParsedMarkdown => ({ text: source, lineStarts: [0, 10, 30, 41, 58],
  chunks: ['<h1 data-qf-node="h">Heading</h1><p><img data-qf-resource="r0" alt="pixel"><a data-qf-resource="r1">link</a></p><div data-qf-node="d" data-qf-diagram="d"><p>pending</p></div>'],
  blocks: [{ id: 'h', kind: 'heading', source: { startLine: 0, endLineExclusive: 1 }, start: { nodeId: 'h', edge: 'top' }, end: { nodeId: 'h', edge: 'bottom' } }],
  headings: [{ id: 'h', slug: 'heading', label: 'Heading', level: 1, sourceLine: 0 }],
  outline: [{ id: 'h', label: 'Heading', level: 1, target: { kind: 'markdown', blockId: 'h', sourceLine: 0 }, children: [] }],
  resources: [{ id: 'r0', kind: 'image', destination: 'pixel.png', label: 'pixel' }, { id: 'r1', kind: 'link', destination: 'other.md', label: 'link' }],
  diagrams: [{ id: 'd', language: 'mermaid', source: 'graph TD;A-->B', sourceLine: 3, endLineExclusive: 6 }] });
const context = (generation: number, signal: AbortSignal, publish: (event: RendererEvent) => void = () => {}): RenderContext => ({ documentId: 'doc', generation, signal, resources: { own() {}, async dispose() {} }, publish });
const input = (generation: number): TextPreviewInput => ({ snapshot: buffers.capturePreview('doc'), stamp: { documentId: 'doc', rendererGeneration: generation, bufferRevision: buffers.get('doc').revision, requestId: `run-${generation}` }, resourceScopeToken: `scope-${generation}` });
const internals = (adapter: MarkdownAdapter) => (adapter as unknown as { parsed: ParsedMarkdown }).parsed;
const results: { name: string; detail?: unknown }[] = [];
async function run() {
  const cache = new MarkdownParseResultCache(); let parses = 0, parserDisposals = 0, images = 0, imageDisposals = 0, links = 0, linkDisposals = 0, diagrams = 0, diagramDisposals = 0;
  const tokens: string[] = [], customResults: ParsedMarkdown[] = []; let canonical: ParsedMarkdown | undefined;
  for (const generation of [1, 2]) {
    const custom = model(); customResults.push(custom);
    const adapter = new MarkdownAdapter({ parseResultCache: cache, createParser: () => ({ async parse() { parses++; return custom; }, dispose() { parserDisposals++; } }),
      resources: { async image(authority) { images++; tokens.push('resourceScopeToken' in authority ? authority.resourceScopeToken : authority.readToken); const url = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'], { type: 'image/svg+xml' })); return { url, decodedNodes: 1, dispose() { imageDisposals++; URL.revokeObjectURL(url); } }; },
        async link(authority) { links++; tokens.push('resourceScopeToken' in authority ? authority.resourceScopeToken : authority.readToken); return { commandId: `link-${generation}`, dispose() { linkDisposals++; } }; }, activate() {} },
      diagrams: { attach(placeholder, element) { diagrams++; check(placeholder.source === 'graph TD;A-->B', 'old diagram mutation leaked'); placeholder.source = 'external service mutation'; element.textContent = 'diagram ready'; return { dispose() { diagramDisposals++; } }; } },
    });
    await adapter.prepareText(input(generation), context(generation, new AbortController().signal, event => {
      if (event.type === 'outline') { (event.outline[0] as { label: string }).label = 'external publish'; (event.outline[0].target as { sourceLine: number }).sourceLine = 999; }
    }));
    const parsed = internals(adapter); if (canonical) check(canonical === parsed, 'cache hit cloned graph'); else canonical = parsed;
    check(Object.isFrozen(parsed.blocks[0].source) && Object.isFrozen(parsed.outline[0].target!), 'nested model not frozen');
    check(!Object.isFrozen(custom), 'custom parser caller was frozen'); custom.outline[0] = { ...custom.outline[0], label: 'caller changed' };
    const root = document.createElement('div'); root.className = 'stage'; document.querySelector('#root')!.append(root); await adapter.mount(root); await frames();
    const copy = adapter.getOutline(); (copy[0].target as { sourceLine: number }).sourceLine = 88;
    check(parsed.outline[0].label === 'Heading' && (parsed.outline[0].target as { sourceLine: number }).sourceLine === 0, 'outbound outline changed canonical');
    check(parsed.diagrams[0].source === 'graph TD;A-->B', 'outbound diagram changed canonical');
    await adapter.dispose(); root.remove(); check(images === generation && imageDisposals === generation && links === generation && linkDisposals === generation && diagrams === generation && diagramDisposals === generation, 'per-run resource release mismatch');
  }
  check(parses === 1 && parserDisposals === 1 && tokens.join(',') === 'scope-1,scope-1,scope-2,scope-2', 'cache reused authority or worker instead of only plain model');
  results.push({ name: 'custom-parser isolation + samegraph hit + fresh image/link/diagram authority and release', detail: { parses, parserDisposals, images, imageDisposals, links, linkDisposals, diagrams, diagramDisposals, tokens } });

  let count = 0; const versionCache = new MarkdownParseResultCache();
  const prepare = async (i: number, next = input(i)) => {
    const a = new MarkdownAdapter({ parseResultCache: versionCache, createParser: () => ({ async parse() { count++; return model(next.snapshot.text); }, dispose() {} }) });
    await a.prepareText(next, context(i, new AbortController().signal)); await a.dispose();
  };
  await prepare(3); await prepare(4); check(count === 1, 'sameversion did not hit');
  buffers.apply('doc', { changes: { from: 0, insert: 'dirty\n' } }); await prepare(5); check(count === 2, 'dirtyrevision did not invalidate');
  const captured = buffers.captureSave('doc'); buffers.acknowledgeSaved(captured, 'saved-base'); await prepare(6); check(count === 3, 'savebase did not invalidate');
  const missing = input(7); await prepare(7, { ...missing, snapshot: { ...missing.snapshot, baseVersion: undefined } }); await prepare(8, { ...missing, snapshot: { ...missing.snapshot, baseVersion: '' } }); check(count === 5, 'legacy/QL missingbase was cached');
  results.push({ name: 'dirty revision/save base invalidation and missing/invalid QL version bypass', detail: { parseCalls: count } });

  const lateCache = new MarkdownParseResultCache(), abort = new AbortController(); let resolveLate!: (parsed: ParsedMarkdown) => void, lateDisposals = 0;
  const parser: MarkdownParseService = { parse() { return new Promise(resolve => { resolveLate = resolve; }); }, dispose() { lateDisposals++; } };
  const late = new MarkdownAdapter({ parseResultCache: lateCache, createParser: () => parser }); const waiting = late.prepareText(input(9), context(9, abort.signal)).then(() => false, cause => cause.name === 'AbortError');
  abort.abort(); await late.dispose(); resolveLate(model()); check(await waiting && lateCache.size === 0 && lateDisposals > 0, 'aborted late result admitted');
  const failed = new MarkdownAdapter({ parseResultCache: lateCache, createParser: () => ({ async parse() { throw Error('MARKDOWN_PARSE_TIMEOUT'); }, dispose() {} }) });
  check(await failed.prepareText(input(10), context(10, new AbortController().signal)).then(() => false, () => true), 'error should reject'); check(lateCache.size === 0, 'failure cached'); await failed.dispose();
  const oversize = input(11); const big = new MarkdownAdapter({ parseResultCache: cache, createParser: () => { throw Error('size check must precede parser'); } });
  check(await big.prepareText({ ...oversize, snapshot: { ...oversize.snapshot, text: 'x'.repeat(5 * 1024 * 1024 + 1) } }, context(11, new AbortController().signal)).then(() => false, e => e.error?.code === 'FILE_TOO_LARGE'), 'size guard skipped'); await big.dispose();
  results.push({ name: 'late abort/error never admitted; existing size check remains before hit/parser', detail: { lateDisposals } });

  // Actual Worker on a miss and no Worker on a hit; diagnostics wrap constructors
  // only inside this fixture and do not enter the reader build.
  const WorkerType = window.Worker; let created = 0, terminated = 0;
  window.Worker = class extends WorkerType { constructor(...args: ConstructorParameters<typeof Worker>) { super(...args); created++; } terminate() { terminated++; super.terminate(); } };
  const realCache = new MarkdownParseResultCache(), realInputs = { ...input(12), snapshot: { ...buffers.capturePreview('doc'), text: '# Real Worker\n\n<script>window.pwned=true</script>\n\n[external](https://evil.test/)\n\n![remote](https://evil.test/i.png)' } };
  let realParsed: ParsedMarkdown | undefined;
  for (const generation of [12, 13]) {
    const a = new MarkdownAdapter({ parseResultCache: realCache }); await a.prepareText({ ...realInputs, stamp: { ...realInputs.stamp, rendererGeneration: generation } }, context(generation, new AbortController().signal));
    if (realParsed) check(realParsed === internals(a), 'realWorker hit did not reuse'); else realParsed = internals(a);
    const root = document.createElement('div'); root.className = 'stage'; document.querySelector('#root')!.append(root); await a.mount(root); await frames();
    check(root.textContent?.includes('Real Worker') && !root.querySelector('script,iframe') && !root.querySelector('img[src^="https:"]'), 'same sanitization path changed on hit'); await a.dispose(); root.remove();
  }
  check(created === 1 && terminated === 1, 'real parseWorker lifetime not miss-only'); window.Worker = WorkerType;
  results.push({ name: 'real Worker firstparse/hot hit with identical safe DOM and original remote-resource policy', detail: { created, terminated, samePrivateResult: true } });

  const originalCache = new MarkdownParseResultCache(); let originalModel: ParsedMarkdown | undefined, originalParses = 0, attached = 0, disposedDiagrams = 0;
  const timings: number[] = [];
  for (const generation of [14, 15]) {
    const a = new MarkdownAdapter({ parseResultCache: originalCache, diagrams: { attach(placeholder, element) {
      attached++; check(placeholder.source.length > 0 && placeholder.language === 'mermaid', 'original diagram source changed'); placeholder.source = 'consumer mutation'; element.textContent = 'Declared diagram-service double'; return { dispose() { disposedDiagrams++; } };
    } } });
    const ctx: RenderContext = { ...context(generation, new AbortController().signal), documentId: 'original-chatkit' };
    const began = performance.now(); await a.prepareText({ snapshot: { documentId: 'original-chatkit', bufferRevision: 0, baseVersion: 'immutable-original', kind: 'markdown', language: null, text: originalMarkdown }, resourceScopeToken: `original-${generation}`, stamp: { documentId: 'original-chatkit', rendererGeneration: generation, bufferRevision: 0, requestId: String(generation) } }, ctx); timings.push(performance.now() - began);
    const parsed = internals(a); if (originalModel) check(originalModel === parsed, 'original hotmodel cloned or reparsed'); else { originalModel = parsed; originalParses++; }
    check(parsed.headings.length === 13 && parsed.diagrams.length === 3 && parsed.text === originalMarkdown, 'immutable complete original was reduced');
    const root = document.createElement('div'); root.className = 'stage'; document.querySelector('#root')!.append(root); await a.mount(root); await frames();
    check(parsed.diagrams.every(d => d.source !== 'consumer mutation') && !root.querySelector('script,iframe'), 'original result isolation/sanitization changed'); await a.dispose(); root.remove();
  }
  check(originalParses === 1 && attached === 6 && disposedDiagrams === 6, 'original miss/hit did not recreate/release three diagram services'); originalCache.dispose();
  results.push({ name: 'complete immutable ChatKit Markdown realWorker miss/hit preserves13headings/3diagram source models and perrun service lifecycle', detail: { originalParses, attached, disposedDiagrams, componentPrepareMs: timings, diagramRendering: 'explicit service double;actual engine/pixels not claimed' } });

  const noClient = { async resolveResource() { throw Error('unused'); }, async readResource() { throw Error('unused'); }, async registerLink() { return { linkId: 'local', kind: 'local' as const }; }, async issueLinkGesture() { return 'gesture'; }, async resolveDocumentLink() { throw Error('unused'); }, async openExternalLink() {} };
  const factory = createTextProductRendererFactory({ client: noClient }); let firstModel: ParsedMarkdown | undefined, factoryCache: MarkdownParseResultCache | undefined, scopes = 0;
  const scope = (): ResourceScope => { const cleanups: (() => void | Promise<void>)[] = []; return { own(fn) { cleanups.push(fn); }, async dispose() { scopes++; await Promise.all(cleanups.splice(0).map(fn => fn())); } }; };
  const hostRoot = document.createElement('div'); hostRoot.className = 'stage'; document.querySelector('#root')!.append(hostRoot);
  const host = new TextPreviewHost({ surface: { stage() { const node = document.createElement('div'); node.className = 'stage'; hostRoot.append(node); return node; }, commit(node) { for (const child of [...hostRoot.children]) if (child !== node) child.remove(); }, remove(node) { node.remove(); } },
    factory: Object.assign(async (...args: Parameters<typeof factory>) => { const a = await factory(...args); const owned = (a as unknown as { options: { parseResultCache: MarkdownParseResultCache } }).options.parseResultCache;
      if (factoryCache) check(factoryCache === owned, 'factory created multiple owners'); else factoryCache = owned;
      const original = a.prepareText.bind(a); a.prepareText = async (...input) => { await original(...input); const current = internals(a as MarkdownAdapter); if (!firstModel) firstModel = current; else check(firstModel === current, 'factory failed host-scoped reuse'); }; return a; }, { claimHost: factory.claimHost, dispose: factory.dispose }), onEvent() {} });
  const snapshot = { documentId: 'doc', bufferRevision: 0, baseVersion: 'factory-base', kind: 'markdown' as const, language: null, text: '# Factory\nbody' };
  const entry = { id: 'doc', kind: 'markdown', viewState: defaultViewState('markdown') } as DocumentEntry;
  for (const generation of [20, 22]) { const resources = scope(); await host.activate(entry, generation, { snapshot, resources, resourceScopeToken: `factory-${generation}` }); await frames(); check(host.isInteractive('doc', generation), 'actual host not ready'); await host.clear(generation + 1); await resources.dispose(); }
  check(factoryCache?.size === 1, 'host cache did not survive clear'); await host.dispose(); check(factoryCache?.size === 0 && factoryCache?.retainedCharge === 0, 'final host disposal retained cache'); check(scopes === 2, 'each fresh outer resource scope disposed'); hostRoot.remove();
  const replacementFactory = createTextProductRendererFactory({ client: noClient }); const ctx = context(200, new AbortController().signal); const replacement = await replacementFactory('markdown', ctx); await replacement.prepareText({ snapshot, resourceScopeToken: 'replacement', stamp: { documentId: 'doc', rendererGeneration: 200, bufferRevision: 0, requestId: 'new-host' } }, ctx);
  check(internals(replacement as MarkdownAdapter) !== firstModel, 'disposed factory cache leaked into new owner'); await replacement.dispose(); await ctx.resources.dispose(); replacementFactory.dispose?.();
  results.push({ name: 'real product factory + TextPreviewHost reuse across clear, final dispose and new host isolation', detail: { scopes } });
  cache.dispose(); versionCache.dispose(); lateCache.dispose(); realCache.dispose(); check(cache.size === 0 && cache.retainedCharge === 0, 'final cache dispose nonzero');
  check(!!parseResultKey(snapshot), 'snapshot key missing');
  return { status: 'passed', results, scope: 'real production classes/Worker browser components; explicit parser/resource/diagram doubles only where declared;not native RSS or official/performance acceptance' };
}
declare global { interface Window { parseCacheResult: Promise<unknown> } }
window.parseCacheResult = run().catch(cause => ({ status: 'failed', error: String(cause.stack ?? cause), completed: results }));
