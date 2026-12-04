import '../../../src/style.css';
import { MarkdownAdapter } from '../../../src/renderers/markdown/adapter';
import { MarkdownParseResultCache } from '../../../src/renderers/markdown/parse-result-cache';
import { EditingRuntime } from '../../../src/app/editing-runtime';
import { TextPreviewHost } from '../../../src/app/text-preview-host';
import { createTextProductRendererFactory } from '../../../src/app/text-product-renderers';
import { defaultViewState, type DocumentEntry } from '../../../src/domain/document';
import type { TextNativeClient } from '../../../src/native/text-client';
import type { NativeClient } from '../../../src/native/client';
import type { TextPreviewFactory } from '../../../src/renderers/contracts';
import type { ParsedMarkdown } from '../../../src/renderers/markdown/model';
const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const realSet = window.setTimeout.bind(window), realClear = window.clearTimeout.bind(window);
let now = 0, next = 1000000;
const timers = new Map<number, { at: number; callback: () => void }>();
window.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
  if (delay === 20000 && typeof callback === 'function') { const id = next++; timers.set(id, { at: now + delay, callback: () => callback(...args) }); return id; }
  return realSet(callback, delay, ...args);
}) as typeof window.setTimeout;
window.clearTimeout = ((id?: number) => { if (id !== undefined && timers.delete(id)) return; realClear(id); }) as typeof window.clearTimeout;
async function advance(ms: number) { now += ms; for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.callback(); } await flush(); }
const results: { name: string; detail?: unknown }[] = [];
const entry = (id: string): DocumentEntry => ({ id, registrationId: 'owner-' + id, kind: 'markdown', language: null, fileRef: 'ref-' + id, viewState: defaultViewState('markdown'), displayName: id, displayPath: '/component/' + id } as DocumentEntry);
const text = '# Idle\n[link](local.md)';
const model = (): ParsedMarkdown => ({ text, lineStarts: [0, 7], chunks: ['<h1>Idle</h1><p><a data-qf-resource="r">link</a></p>'], blocks: [], headings: [], outline: [], diagrams: [], resources: [{ id: 'r', kind: 'link', destination: 'local.md', label: 'link' }] });
async function run() {
  const cache = new MarkdownParseResultCache(), entries = new Map(Array.from({ length: 20 }, (_, i) => [String(i), entry(String(i))]));
  let parses = 0, links = 0, releasedLinks = 0, trimCalls = 0, scopes = 0;
  const tokens: string[] = [], opened: string[] = [], closed: string[] = []; const adapters: MarkdownAdapter[] = [];
  const factory: TextPreviewFactory = (_kind, context) => {
    const adapter = new MarkdownAdapter({ parseResultCache: cache, createParser: () => ({ async parse() { parses++; return model(); }, dispose() {} }), resources: {
      async image() { throw Error('No image in this component fixture'); },
      async link(authority) { links++; tokens.push('resourceScopeToken' in authority ? authority.resourceScopeToken : authority.readToken); return { commandId: 'command-' + links, dispose() { releasedLinks++; } }; }, activate() {},
    } }); adapters.push(adapter); context.resources.own(() => { scopes++; }); return adapter;
  };
  factory.scheduleIdleTrim = (ids, canTrim, settled) => cache.scheduleIdleTrim(ids, () => { const ready = canTrim(); if (ready) trimCalls++; return ready; }, settled); factory.dispose = () => cache.dispose();
  let readGate: { promise: Promise<void>; resolve(): void } | undefined;
  const textClient = {
    async readTextSnapshot(binding: { documentId: string }, generation: number) { if (readGate) { const hold = readGate; readGate = undefined; await hold.promise; } return { bytes: new TextEncoder().encode(text), lease: { documentId: binding.documentId, generation, writable: true, baseVersion: 'base-' + binding.documentId } }; },
    async openResources(binding: { documentId: string }, generation: number) { const resourceScopeToken = 'scope-' + generation; opened.push(resourceScopeToken); return { documentId: binding.documentId, generation, resourceScopeToken }; },
    async closeResources(token: string) { closed.push(token); }, async releaseBaseline() {},
  } as unknown as TextNativeClient;
  const runtime = new EditingRuntime({ root: document.querySelector<HTMLElement>('#root')!, client: {} as NativeClient, textClient, factory,
    entryFor: id => entries.get(id), onEvent() {}, onView() {}, reload() {} });
  let generation = 0;
  const activate = async (id: string) => { await runtime.activate(entries.get(id)!, ++generation); await flush(); check(runtime.isInteractive(id, generation), 'actual runtime body not interactive:' + id); };
  await activate('0');
  for (let round = 0; round < 4; round++) { for (const i of [...Array.from({ length: 19 }, (_, i) => i + 1), 0]) await activate(String(i)); await advance(10000); }
  check(parses === 20 && trimCalls === 0 && cache.size === 20, '10srounds lost cache');
  const activeModel = (adapters.at(-1) as unknown as { parsed: ParsedMarkdown }).parsed;
  await advance(9999); check(trimCalls === 0, 'trim before20s'); await advance(1); check(trimCalls === 1 && cache.size === 3, '20sidle not active+2');
  check((adapters.at(-1) as unknown as { parsed: ParsedMarkdown }).parsed === activeModel && runtime.workspace.previewRoot.textContent?.includes('Idle'), 'active body changed');
  for (const i of [...Array.from({ length: 19 }, (_, i) => i + 1), 0]) await activate(String(i));
  check(parses === 37, 'next20expected17newparses');
  check(links === 101 && releasedLinks === 100 && opened.length === 101 && closed.length === 100 && new Set(tokens).size === 101, 'resource scopes/links were cached or unreleased');
  results.push({ name: 'actualEditingRuntime/MarkdownAdapter/Host20misses+10sroundhits;20sidle leaves3;next20 adds17misses;fresh perrun links/scopes', detail: { parses, links, releasedLinks, scopes, opened: opened.length, closed: closed.length } });
  const buffers = runtime.session.buffers; buffers.apply('0', { changes: { from: text.length, insert: '\nDRAFT' }, selection: { anchor: 3 } }); await flush();
  const saved = buffers.captureSave('0'), state = buffers.get('0').state, base = buffers.get('0').baseVersion, version = buffers.captureVersion('0');
  await advance(20000); check(buffers.get('0').state === state && buffers.matches(version) && buffers.hasPendingSave('0') && buffers.get('0').dirty && buffers.get('0').baseVersion === base, 'cachetrim changed authority/history/save');
  buffers.releaseSave(saved); check(buffers.undo('0').accepted && buffers.get('0').state.doc.toString() === text, 'undo lost aftertrim'); check(buffers.redo('0').accepted, 'redo lost aftertrim'); await flush();
  const noReadChange = buffers.get('0').state;
  await advance(19000); let release!: () => void; readGate = { promise: new Promise<void>(r => release = r), resolve: () => release() }; const blocked = readGate;
  entries.set('new', entry('new')); const pending = runtime.activate(entries.get('new')!, ++generation); await flush(); const count = trimCalls;
  await advance(25000); check(trimCalls === count, 'source read pending allowed trim'); blocked.resolve(); await pending; await flush(); await advance(19999); check(trimCalls === count, 'source settle did not restart20s'); await advance(1); check(trimCalls === count + 1 && buffers.get('0').state === noReadChange, 'source settle failed/old draft changed');
  results.push({ name: 'actualruntime idle hold across source read;dirty Undo/Redo/selection/base/savecapture unchanged;settle rearms once' });
  await runtime.clear(); await flush(); await advance(19999); check(cache.size > 0, 'finalclear clearedimmediately'); await advance(1); check(cache.size === 0, 'finalclear not derivedempty');
  await runtime.dispose(); await advance(20000); check(timers.size === 0 && opened.length === closed.length && links === releasedLinks && scopes === opened.length, 'dispose timers/resources remain');
  results.push({ name: 'finalclear20s derivedempty;dispose releases timer+perrun resources without nativeowner/Buffer eviction' });

  const noClient = { async resolveResource() { throw Error('unused'); }, async readResource() { throw Error('unused'); }, async registerLink() { return { linkId: 'x', kind: 'local' as const }; }, async issueLinkGesture() { return 'x'; }, async resolveDocumentLink() { throw Error('unused'); }, async openExternalLink() {} };
  const product = createTextProductRendererFactory({ client: noClient }); let owned: MarkdownParseResultCache | undefined;
  const unloadedTimers = timers.size; check(product.scheduleIdleTrim?.([], () => true, () => { throw Error('Unloaded cache settled a task'); }) === undefined && timers.size === unloadedTimers, 'unloaded productcache constructed a task');
  const wrapped: TextPreviewFactory = async (...args) => { const a = await product(...args); owned = (a as unknown as { options: { parseResultCache: MarkdownParseResultCache } }).options.parseResultCache; return a; };
  wrapped.scheduleIdleTrim = product.scheduleIdleTrim; wrapped.dispose = product.dispose; wrapped.claimHost = product.claimHost;
  const holder = document.createElement('section'); holder.className = 'stage'; document.querySelector('#root')!.append(holder);
  const host = new TextPreviewHost({ factory: wrapped, onEvent() {}, surface: { stage() { const node = document.createElement('div'); node.className = 'stage'; holder.append(node); return node; }, commit(node) { for (const child of [...holder.children]) if (child !== node) child.remove(); }, remove(node) { node.remove(); } } });
  for (let i = 0; i < 5; i++) await host.activate(entry('actual-' + i), i, { snapshot: { documentId: 'actual-' + i, kind: 'markdown', language: null, baseVersion: 'b', bufferRevision: 0, text: '# Realworker' }, resourceScopeToken: 'scope-p' + i, resources: { own() {}, async dispose() {} } });
  await flush(); check(owned?.size === 5, 'productfactory cache missing'); await advance(20000); check(owned?.size === 3 && holder.textContent?.includes('Realworker'), 'real productfactory idle port missing'); await host.dispose(); check(owned?.size === 0 && product.scheduleIdleTrim?.([], () => true, () => {}) === undefined, 'productfactory finaldispose failed');
  results.push({ name: 'actualproductfactory dynamicMarkdown/realWorker idleport leaves3 and keeps committedreadable;finaldispose0' });
  return { status: 'passed', results, scope: 'built component with controlled20stimer only;actual productionclasses/worker;declared native/parser/linkdoubles;notordinary/nativeRSS/30srecoveryacceptance' };
}
declare global { interface Window { idleParseResult: Promise<unknown> } }
window.idleParseResult = run().catch(cause => ({ status: 'failed', error: String(cause.stack ?? cause), completed: results })).finally(() => { window.setTimeout = realSet; window.clearTimeout = realClear; });
