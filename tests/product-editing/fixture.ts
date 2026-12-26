import '../../src/style.css';
import { AppController } from '../../src/app/controller';
import { DocumentStore } from '../../src/app/document-store';
import { sessionContent } from '../../src/session/snapshot';
import { RendererRegistry } from '../../src/app/renderer-registry';
import { registerProductRenderers } from '../../src/app/product-renderers';
import { nativeDocumentSource } from '../../src/app/native-document-source';
import { createTextNativeClient } from '../../src/native/text-client';
import type { NativeClient, ReadLease } from '../../src/native/client';
import type { CommandIntent } from '../../src/app/command-router';
import type { DesktopClient, OpenEventEnvelope } from '../../src/native/desktop-client';
import { defaultLayout, defaultViewState, type RegisteredDocument, type RegistrationBatch } from '../../src/domain/document';
import type { SessionSnapshot } from '../../src/session/schema';
import type { OutlineItem, OutlineTarget } from '../../src/domain/outline';
import type { ProductReader } from '../../src/app/product-reader';
import { readerError, ReaderFailure } from '../../src/domain/errors';
import { appI18n } from '../../src/i18n/app';
import type { AdoptProbeResult, FileChangeHint, ProbeResult, WatchControlState } from '../../src/contracts/v03';
import type { ActiveDocumentClient } from '../../src/native/active-document-client';
import { resourceAuthorityToken } from '../../src/renderers/contracts';
import type { HtmlWebPageService } from '../../src/renderers/html/services';
import { preferences, shareDependencies, shareTest } from './share-fixture';
import { pdfSample } from '../pdf/samples';
import { waitForPdfFrames } from '../pdf/visible-frames';
import type { InvokeArgs } from '@tauri-apps/api/core';
import type { DocumentBinding } from '../../src/native/text-client';
const encode = (text: string) => new TextEncoder().encode(text);
const disk = new Map<string, Uint8Array>([['md', encode('# Alpha\n\nOriginal text.\n')], ['other', encode('# Other\n\nSecond document.\n')],
  ['code', encode('{"value":1}')], ['html', encode('<!doctype html><html><body><h1>HTML document</h1><p>Original HTML</p></body></html>')],
  ['plain', encode('Plain text\r\nsecond line\rthird line\n')], ['pdf', new Uint8Array(pdfSample({ pages: 3, outline: true }))]]);
const docs = new Map<string, RegisteredDocument>([...disk.keys()].map(id => [id, { id, fileRef: `ref-${id}`, displayName: `${id}.${id === 'md' || id === 'other' ? 'md' : id === 'code' ? 'json' : id === 'plain' ? 'txt' : id}`,
  displayPath: `/fixtures/${id}`, kind: id === 'md' || id === 'other' ? 'markdown' : id === 'code' ? 'code' : id === 'plain' ? 'text' : id as 'html' | 'pdf', language: id === 'code' ? 'json' : null, registrationId: `reg-${id}-0` }]));
const archives = new Map([['md', [
  { version: 9, savedAtMs: Date.UTC(2026, 11, 2, 10), text: '# Oldest\n' },
  { version: 7, savedAtMs: Date.UTC(2026, 11, 10, 10), text: '\uFEFF# Archived\r\n\r\nMixed endings.\rLast line\n' },
  { version: 5, savedAtMs: Date.UTC(2026, 11, 5, 10), text: '# Intermediate\n' },
]]]);
const pdfArchives = [1, 2].map(version => ({
  version, savedAtMs: Date.UTC(2026, 11, version + 3, 10), bytes: new Uint8Array(pdfSample({ pages: version })),
}));
const historyCalls: { command: string; request: DocumentBinding & { version?: number } }[] = [];
const historyDelays = new Map<string, { promise: Promise<void>; resolve: () => void }>();
const historyFailures = new Set<string>();
const boot: { disk?: Record<string, string>; previous?: string; coldOpen?: string[]; restoreDelayMs?: number; missing?: string } = JSON.parse(sessionStorage.getItem('reading-entrypaths') ?? '{}');
for (const [id, text] of Object.entries(boot.disk ?? {})) disk.set(id, encode(text));
const fixtureParams = new URLSearchParams(location.search);
const htmlScriptTests = fixtureParams.has('html-scripts');
const watchFiles = fixtureParams.has('watch-files');
const sessionKey = htmlScriptTests || fixtureParams.has('persist-session') ? 'product-test-session' : null;
const counts = { textReads: 0, binaryReads: 0, transfers: 0, commits: 0, resourcesOpened: 0, resourcesClosed: 0, baselineReleaseCalls: 0, resourceCloseCalls: 0, readerClearCalls: 0, ownershipFlushCalls: 0, controllerFlushCalls: 0, windowSizes: [] as { width: number; height: number; fitScreen: boolean }[], released: [] as string[], finish: [] as boolean[], copiedFiles: [] as DocumentBinding[], revealed: [] as { documentId: string; registrationId: string }[], navigations: [] as OutlineTarget[] };
const reselection = { picked: [] as string[], released: [] as { id: string; registrationId?: string | null }[] };
let failReveal = false;
let saved: SessionSnapshot = { schemaVersion: 2, revision: 0, documents: [], activeDocumentId: null, order: { pinnedIds: [], readingIds: [] }, layout: defaultLayout() };
const savedSession = sessionKey && sessionStorage.getItem(sessionKey);
if (savedSession) saved = JSON.parse(savedSession);
const reads = new Map<string, { id: string; bytes: Uint8Array }>(), baselines = new Map<string, { owner: string; bytes: Uint8Array }>();
const attempts = new Map<string, { request: Record<string, unknown>; chunks: Uint8Array[]; token: string; result?: unknown; hideNextQuery?: boolean }>();
let holdCommit: Promise<void> | undefined, releaseCommit: (() => void) | undefined;
let transferGate: Promise<void> | undefined, releaseTransfer: (() => void) | undefined;
let listGate: Promise<void> | undefined, releaseList: (() => void) | undefined;
let holdSession: Promise<void> | undefined, releaseSession: (() => void) | undefined;
let baselineReleaseGate: Promise<void> | undefined, releaseBaselines: (() => void) | undefined;
let resourceCloseGate: Promise<void> | undefined, releaseResources: (() => void) | undefined;
let ownershipFlushGate: Promise<void> | undefined, releaseOwnershipFlush: (() => void) | undefined;
let readerClearGate: Promise<void> | undefined, releaseReaderClear: (() => void) | undefined;
const resourceTokens = new Set<string>();
let holdRead: { id: string; task: Promise<void>; release(): void } | undefined;
let holdProbe: Promise<void> | undefined, releaseProbe: (() => void) | undefined;
let gate: { pending: string | null; canceled: Set<string>; allowed: boolean } | undefined;
let cancelReply: 'normal' | 'reject' | 'hang' = 'normal', holdNativeCommit = false;
const heldNativeCommits: { id: string; resolve(): void; reject(cause: unknown): void }[] = [];
const finishAttempts: { id: string; exit: boolean }[] = [];
let lostAfterCommit = false;
let failRead = '', failResources = false, failSession = false, failFinish = false, unknownSave = false;
let picker: RegistrationBatch = { successes: [], failures: [] }, reselected: string | null = null;
let reselectGate: Promise<void> | undefined, releaseReselect: (() => void) | undefined;
let commandHandler: (intent: CommandIntent) => void = () => {};
const hash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()))].map(x => x.toString(16).padStart(2, '0')).join('');
const reportId = 'a'.repeat(64), notesId = 'b'.repeat(64);
if (htmlScriptTests || watchFiles) {
  const markdown = fixtureParams.has('markdown-report');
  for (const [id, source, displayName] of [[reportId, markdown ? 'md' : 'html', markdown ? 'report.md' : 'report.html'], [notesId, 'other', 'notes.md']]) {
    docs.set(id, { ...docs.get(source)!, id, fileRef: `ref-${id}`, displayName, displayPath: `/fixtures/${displayName}`, registrationId: crypto.randomUUID() });
    if (!disk.has(id)) disk.set(id, disk.get(source)!);
  }
}
const htmlPages = new Map<string, { html: string; inlineScripts: readonly string[]; interactive: boolean }>();
let failHtmlPreview = false, htmlCreateGate: Promise<void> | undefined, releaseHtmlCreate: (() => void) | undefined;
const webPages: HtmlWebPageService = {
  async create(authority, html, inlineScripts = [], interactive = false) {
    if (!resourceTokens.has(resourceAuthorityToken(authority))) throw new Error('TOKEN_EXPIRED');
    if (failHtmlPreview) throw new ReaderFailure(readerError('HTML_SCRIPT_FAILED', 'fixture-html'));
    const id = crypto.randomUUID();
    htmlPages.set(id, { html, inlineScripts, interactive });
    await htmlCreateGate;
    return { url: `${location.origin}/__product-html/${id}/__document__.html`, async dispose() { htmlPages.delete(id); } };
  },
};
let watch: WatchControlState = { activationEpoch: 0, snapshot: null };
const watchedDocuments: string[] = [];
let watchWake: ((hint: FileChangeHint) => void) | undefined;
let changedHtml = false, diskRevision = crypto.randomUUID();
let candidate: Extract<ProbeResult, { status: 'candidate' }> | undefined;
const activeClient: Pick<ActiveDocumentClient, 'setActiveWatch' | 'getActiveWatchState' | 'onWake' | 'probe' | 'adopt' | 'release'> = {
  async setActiveWatch({ operationId, binding, activationEpoch }) {
    if (binding) watchedDocuments.push(binding.documentId);
    watch = { activationEpoch, snapshot: binding ? { binding: { ...binding, watchId: crypto.randomUUID() }, sequence: 0, state: 'watching', latestHint: null } : null };
    return { operationId, status: 'applied', control: watch };
  },
  async getActiveWatchState() { return watch; },
  async onWake(handler) { watchWake = handler; return () => { watchWake = undefined; }; },
  async probe({ handle, generation }) {
    if (holdProbe) await holdProbe;
    if (handle.documentId === failRead) return { status: 'unavailable', stamp: handle, error: readerError('FILE_MISSING', 'probe') };
    if (handle.documentId !== reportId || !changedHtml) return { status: 'unchanged', stamp: handle, diskRevision };
    const bytes = disk.get(reportId)!.slice(), readToken = crypto.randomUUID(), baseVersion = crypto.randomUUID();
    reads.set(readToken, { id: reportId, bytes });
    candidate = { status: 'candidate', stamp: handle, probeToken: crypto.randomUUID(), diskRevision, identityChanged: false,
      contentSha256: await hash(bytes), expiresInMs: 30_000, lease: { kind: 'text', readToken, baseVersion, generation, byteLength: bytes.length } };
    return candidate;
  },
  async adopt({ expected, probeToken, transferBaseline }): Promise<AdoptProbeResult> {
    if (candidate?.probeToken !== probeToken) throw new Error('PROBE_STALE');
    baselines.set(candidate.lease.baseVersion!, { owner: expected.registrationId, bytes: reads.get(candidate.lease.readToken)!.bytes });
    changedHtml = false;
    return { previous: expected, binding: expected, probeToken, diskRevision, lease: candidate.lease, transferredBaseline: transferBaseline?.baseVersion ?? null };
  },
  async release({ operationId, documentId, probeToken }) {
    if (candidate?.probeToken === probeToken) reads.delete(candidate.lease.readToken);
    return { status: 'released', operationId, documentId, probeToken };
  },
};
const textClient = createTextNativeClient(async <T>(command: string, args?: InvokeArgs): Promise<T> => {
  const a = args as Record<string, unknown>;
  let result: unknown;
  const identity = (r: Record<string, unknown>) => ({ documentId: String(r.documentId), saveOperationId: String(r.saveOperationId) });
  const large = a?.documentId === 'html' && fixtureParams.has('large-html');
  if (large && command === 'read_html_page') {
    if (a.index !== 0 && a.expectedRevision !== 'pinned') throw 'FILE_CHANGED';
    const sizeBytes = Number(fixtureParams.get('large-html'));
    result = { sizeBytes, pageCount: Math.ceil(sizeBytes / 65536), revision: 'pinned',
      text: `page ${Number(a.index) + 1} <script>throw new Error()</script>` };
  } else if (command === 'begin_text_read') {
    counts.textReads++; const id = String(a.documentId); if (holdRead?.id === id) await holdRead.task;
    if (docs.get(id)?.registrationId !== a.registrationId) throw 'REGISTRATION_EXPIRED';
    if (id === failRead) throw 'FILE_MISSING';
    if (large && a.allowLargeHtml !== true) throw 'FILE_TOO_LARGE';
    const bytes = disk.get(id)!.slice(), readToken = crypto.randomUUID(), baseVersion = crypto.randomUUID();
    reads.set(readToken, { id, bytes }); baselines.set(baseVersion, { owner: String(a.registrationId), bytes });
    const sha256 = await hash(bytes);
    result = { documentId: id, generation: a.generation, readToken, baseVersion,
      sizeBytes: bytes.length, writable: !large, disk: { size: bytes.length, modifiedNs: '0', sha256 } };
  } else if (command === 'read_document_bytes') result = reads.get(String(a.readToken))!.bytes.slice(Number(a.offset), Number(a.offset) + Number(a.length)).buffer;
  else if (command === 'end_document_read') reads.delete(String(a.readToken));
  else if (command === 'retain_text_baseline') { /* Transport records the retained native baseline above. */ }
  else if (command === 'release_text_baseline') { counts.baselineReleaseCalls++; await baselineReleaseGate; if (baselines.get(String(a.baseVersion))?.owner === a.registrationId) baselines.delete(String(a.baseVersion)); }
  else if (command === 'open_document_resources') {
    if (failResources) throw 'RESOURCE_MISSING';
    counts.resourcesOpened++; const token = crypto.randomUUID(); resourceTokens.add(token);
    result = { documentId: a.documentId, generation: a.generation, resourceScopeToken: token };
  }
  else if (command === 'close_document_resources') { counts.resourceCloseCalls++; await resourceCloseGate; counts.resourcesClosed++; resourceTokens.delete(String(a.resourceScopeToken)); }
  else if (command === 'list_document_history' || command === 'read_document_history') {
    const request = a.request as DocumentBinding & { version?: number };
    historyCalls.push({ command, request });
    if (docs.get(request.documentId)?.registrationId !== request.registrationId) throw 'REGISTRATION_EXPIRED';
    const key = `${request.documentId}:${request.version ?? 'list'}`;
    await historyDelays.get(key)?.promise;
    if (historyFailures.has(key)) throw 'NATIVE_FAILED';
    const versions = archives.get(request.documentId) ?? [];
    if (command === 'list_document_history') {
      result = { versions: request.documentId === 'pdf'
        ? pdfArchives.map(({ version, savedAtMs, bytes }) => ({ version, savedAtMs, byteLength: bytes.length }))
        : versions.map(({ version, savedAtMs, text }) => ({ version, savedAtMs, byteLength: encode(text).length })) };
    } else {
      const saved = versions.find(item => item.version === request.version);
      if (!saved) throw 'FILE_MISSING';
      result = { text: saved.text };
    }
  }
  else if (command === 'begin_document_save') {
    const request = a.request as Record<string, unknown>, baseline = baselines.get(String(request.baseVersion));
    const id = String(request.documentId), bytes = disk.get(id)!;
    if (!baseline || baseline.owner !== request.registrationId) throw 'TOKEN_EXPIRED';
    if (await hash(baseline.bytes) !== await hash(bytes) && request.overwriteConflictToken !== await hash(bytes)) result = { ...identity(request), status: 'conflict', conflictToken: await hash(bytes), disk: { size: bytes.length, modifiedNs: '1', sha256: await hash(bytes) } };
    else { const token = crypto.randomUUID(); attempts.set(token, { request, token, chunks: [] }); result = { ...identity(request), status: 'pending', saveToken: token, receivedBytes: 0 }; }
  } else if (command === 'write_document_save_chunk') throw new Error('Raw save transport is implemented by injected call wrapper');
  else if (command === 'commit_document_save') {
    const attempt = attempts.get(String(a.saveToken))!; await holdCommit;
    if (unknownSave) throw new Error('Lost commit result');
    const bytes = new Uint8Array(attempt.chunks.reduce((n, chunk) => n + chunk.length, 0)); let offset = 0;
    for (const chunk of attempt.chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const id = String(attempt.request.documentId), baseVersion = crypto.randomUUID();
    const previous = disk.get(id)!;
    if (previous.length !== bytes.length || previous.some((value, i) => value !== bytes[i])) {
      const versions = archives.get(id) ?? [];
      const version = Math.max(0, ...versions.map(item => item.version)) + 1;
      versions.push({ version, savedAtMs: Date.now(), text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(previous) });
      archives.set(id, versions);
    }
    disk.set(id, bytes);
    baselines.delete(String(attempt.request.baseVersion)); baselines.set(baseVersion, { owner: String(attempt.request.registrationId), bytes }); counts.commits++;
    result = attempt.result = { ...identity(attempt.request), status: 'committed', bufferRevision: attempt.request.bufferRevision, baseVersion, sha256: await hash(bytes), durabilityWarning: null };
    if (lostAfterCommit) { attempt.hideNextQuery = true; throw new Error('Commit executed but acknowledgement was lost'); }
  } else if (command === 'get_document_save_result') {
    const attempt = [...attempts.values()].find(item => item.request.saveOperationId === a.saveOperationId);
    if (attempt?.hideNextQuery && !a.endUnconfirmed) {
      attempt.hideNextQuery = false; result = { ...identity(a), status: 'unknown' };
    } else if (attempt) {
      if (a.endUnconfirmed) attempt.result ??= { ...identity(a), status: 'unconfirmed' };
      result = attempt.result ?? { ...identity(a), status: 'unknown' };
    } else result = { ...identity(a), status: a.endUnconfirmed ? 'unconfirmed' : 'unknown' };
  } else if (command === 'abort_document_save') {
    const attempt = attempts.get(String(a.saveToken))!;
    result = attempt.result ??= { ...identity(attempt.request), status: unknownSave ? 'unconfirmed' : 'aborted' };
  }
  return result as T;
});
// The short fixture IDs stand in for native document and registration IDs.
textClient.transferBaseline = async ({ documentId, registrationId }, previousRegistrationId, baseVersion) => {
  if (docs.get(documentId)?.registrationId !== registrationId) throw 'REGISTRATION_EXPIRED';
  const baseline = baselines.get(baseVersion);
  if (!baseline || baseline.owner !== previousRegistrationId) throw 'TOKEN_EXPIRED';
  baseline.owner = registrationId;
  counts.transfers++;
  await transferGate;
};
// Raw request bodies remain raw bytes; this substitutes only the IPC transport.
textClient.writeSaveChunk = async (token, offset, bytes) => {
  const attempt = attempts.get(token)!;
  if (offset !== attempt.chunks.reduce((n, chunk) => n + chunk.length, 0)) throw new Error('offset');
  attempt.chunks.push(bytes.slice()); return { documentId: String(attempt.request.documentId), saveOperationId: String(attempt.request.saveOperationId), status: 'pending', saveToken: token, receivedBytes: offset + bytes.length };
};
const client = {
  async beginRead(documentId: string, generation: number, history?: { registrationId: string; version: number }): Promise<ReadLease> {
    counts.binaryReads++;
    const readToken = crypto.randomUUID();
    let bytes = disk.get(documentId)!;
    if (history) {
      historyCalls.push({ command: 'begin_document_read', request: { documentId, ...history } });
      const key = `${documentId}:${history.version}`;
      await historyDelays.get(key)?.promise;
      if (historyFailures.has(key)) throw 'HISTORY_READ_FAILED';
      if (docs.get(documentId)?.registrationId !== history.registrationId) throw 'REGISTRATION_EXPIRED';
      bytes = pdfArchives.find(item => item.version === history.version)!.bytes;
    }
    reads.set(readToken, { id: documentId, bytes });
    return { documentId, generation, readToken, kind: docs.get(documentId)!.kind, sizeBytes: bytes.length, modifiedMs: 0, resourceRootLabel: 'fixture' };
  },
  async readRange(token: string, offset: number, length: number) {
    const read = reads.get(token)!;
    if (read.id === 'pdf') await historyDelays.get('pdf:range')?.promise;
    return read.bytes.slice(offset, offset + length).buffer;
  },
  async endRead(token: string) { reads.delete(token); }, async pickDocuments() { const result = picker; picker = { successes: [], failures: [] }; return result; },
  async reselectDocument(source: string) {
    reselection.picked.push(source);
    await reselectGate;
    if (!reselected) return null;
    const document = { ...docs.get(reselected)!, registrationId: crypto.randomUUID() };
    docs.set(reselected, document);
    return document;
  },
  async releaseDocument(id: string, registrationId?: string | null) {
    counts.released.push(id);
    reselection.released.push({ id, registrationId });
  },
  async copyDocumentFile(documentId: string, registrationId: string) {
    if (docs.get(documentId)?.registrationId !== registrationId) throw new Error('REGISTRATION_EXPIRED');
    counts.copiedFiles.push({ documentId, registrationId });
  },
  async revealDocument(documentId: string, registrationId: string) {
    if (failReveal) throw new ReaderFailure(readerError('FINDER_OPEN_FAILED', 'reveal-document'));
    if (docs.get(documentId)?.registrationId !== registrationId) throw new Error('REGISTRATION_EXPIRED');
    counts.revealed.push({ documentId, registrationId });
  },
  async restoreSession() {
    if (boot.restoreDelayMs) await new Promise(resolve => setTimeout(resolve, boot.restoreDelayMs));
    return { snapshot: saved, references: saved.documents.map(({ id }) => {
      const doc = docs.get(id)!;
      return id === boot.missing ? { ...doc, fileRef: null, registrationId: undefined } : doc;
    }) };
  },
  async saveSession(snapshot: SessionSnapshot) {
    await holdSession; if (failSession) throw 'SESSION_WRITE_FAILED';
    saved = structuredClone(snapshot);
    if (sessionKey) sessionStorage.setItem(sessionKey, JSON.stringify(saved));
    return { committedRevision: snapshot.revision };
  },
  async setWindowSize(width: number, height: number, fitScreen = false) { counts.windowSizes.push({ width, height, fitScreen }); }, async finishClose(id: string, exit: boolean) {
    finishAttempts.push({ id, exit });
    if (failFinish) throw 'WINDOW_BUSY';
    if (gate) {
      if (!exit && gate.canceled.has(id)) return;
      if (gate.pending !== id) throw new ReaderFailure(readerError('TOKEN_EXPIRED', 'close-gate'));
      if (exit && holdNativeCommit) await new Promise<void>((resolve, reject) => { heldNativeCommits.push({ id, resolve, reject }); });
      else if (exit) { gate.allowed = true; gate.pending = null; }
      else { gate.pending = null; gate.canceled.add(id); const mode = cancelReply; cancelReply = 'normal'; if (mode === 'reject') throw new Error('Cancel executed; ACK lost'); if (mode === 'hang') return new Promise<void>(() => {}); }
    }
    counts.finish.push(exit);
  },
  async resolveResource() { throw new ReaderFailure(readerError('RESOURCE_MISSING', 'test')); }, async readResource() { return new ArrayBuffer(0); },
  async registerLink(_token: string, reference: string) {
    const line = reference.match(/^\/fixtures\/.+:(\d+)$/);
    return { linkId: reference, kind: 'local' as const, ...(line && { lineNumber: Number(line[1]) }) };
  },
  async issueLinkGesture() { return 'gesture'; },
  async resolveDocumentLink(_token: string, linkId: string) {
    const name = linkId.replace(/^\/fixtures\//, '').replace(/:\d+$/, '');
    return [...docs.values()].find(doc => doc.displayName === name) ?? docs.get('other')!;
  },
  async openExternalLink() {},
  async onDrop() { return () => {}; }, async onClose() { return () => {}; }, async onCommand(handler: typeof commandHandler) { commandHandler = handler; return () => {}; }, async claimDrop() { return picker; },
} as unknown as NativeClient;
let queue: OpenEventEnvelope[] = [], wake = () => {}, fullscreenHandler: (state: { operationId: string; requested: boolean; actual: boolean; confirmed: boolean }) => void = () => {};
let failFullscreenExit = false, eventSequence = 0;
let fullscreen = { operationId: '', requested: false, actual: fixtureParams.has('fullscreen'), confirmed: true };
const desktop: DesktopClient = {
  async listPendingOpenEvents() { await listGate; return { events: queue, failures: [] }; }, async ackOpenEvent(eventId) { queue = queue.filter(event => event.eventId !== eventId); },
  async onOpenAvailable(handler) { wake = handler; return () => {}; }, async getReaderFullscreenState() { return fullscreen; },
  async setReaderFullscreen(operationId, requested) { if (!requested && failFullscreenExit) throw new ReaderFailure(readerError('WINDOW_BUSY', 'fixture-fullscreen')); fullscreen = { operationId, requested, actual: requested, confirmed: true }; fullscreenHandler(fullscreen); return fullscreen; },
  async onFullscreen(handler) { fullscreenHandler = handler; return () => {}; },
};
const registry = new RendererRegistry(), source = nativeDocumentSource(client, error => app.shell.showError(error));
if (!htmlScriptTests && fixtureParams.get('locale') !== 'en') {
  await appI18n.configure('zh-Hans', ['zh-CN']);
}
const searched: string[][] = [];
const app = new AppController(document.querySelector('#app')!, client, registry, source, {
  macosTitlebar: fixtureParams.has('macos-titlebar'),
  loadSharePreferences: fixtureParams.has('share') ? async () => preferences : undefined,
  ...(fixtureParams.has('share') ? { share: shareDependencies } : {}),
  listSearch: async () => async (terms, targets, signal, report) => {
    signal.throwIfAborted();
    searched.push(targets.map(target => target.documentId));
    report(targets.map(({ documentId }) => {
      const source = new TextDecoder().decode(disk.get(documentId));
      return terms.some(term => source.toLowerCase().includes(term.toLowerCase()))
        ? { documentId, status: 'matched', source: 'content' }
        : { documentId, status: 'unmatched' };
    }));
  },
  editing: { textClient, desktop,
  ...(htmlScriptTests ? { webPages } : {}),
  ...(htmlScriptTests || watchFiles ? { activeClient: activeClient as ActiveDocumentClient } : {}) } });
registerProductRenderers(registry, client, source, app.commands, context => app.isRendererInteractive(context.documentId, context.generation), { showPdfControls: false });
if (new URLSearchParams(location.search).has('restore-html-wrap')) {
  disk.set('html', encode(`<p title="${'long attribute '.repeat(400)}">Restored HTML</p>`));
  const restored = new DocumentStore();
  restored.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document: docs.get('html')! }], failures: [] }, at: 1 });
  const state = restored.getSnapshot();
  restored.dispatch({ type: 'VIEW_CHANGED', documentId: 'html', generation: state.generation, viewState: { ...defaultViewState('html'), mode: 'split', wrap: true } });
  saved = { ...sessionContent(restored.getSnapshot()), revision: 1 };
}
if (boot.previous) {
  const restored = new DocumentStore();
  restored.dispatch({ type: 'REGISTER_BATCH', batch: { successes: [{ inputIndex: 0, document: docs.get(boot.previous)! }], failures: [] }, at: 1 });
  const view = defaultViewState('markdown');
  restored.dispatch({ type: 'VIEW_CHANGED', documentId: boot.previous, generation: restored.getSnapshot().generation,
    viewState: { ...view, sourceLine: 80, driver: 'preview', preview: { id: null, ratio: 0, fallbackRatio: .65 } } });
  saved = { ...sessionContent(restored.getSnapshot()), revision: 5 };
}
if (boot.coldOpen?.length) queue.push({ eventId: crypto.randomUUID(), sequence: ++eventSequence, origin: 'system',
  batch: { successes: boot.coldOpen.map((id, inputIndex) => ({ inputIndex, document: docs.get(id)! })), failures: [] } });
await app.initialize();
const reader = (app as unknown as { host: ProductReader }).host;
const navigateReader = reader.navigate.bind(reader);
reader.navigate = async target => { counts.navigations.push(target); return navigateReader(target); };
let latestOutline: readonly OutlineItem[] = [];
const setOutline = app.shell.setOutline.bind(app.shell);
app.shell.setOutline = items => { latestOutline = items; setOutline(items); };
const clearReader = reader.clear.bind(reader);
reader.clear = async generation => { counts.readerClearCalls++; if (readerClearGate) await readerClearGate; return clearReader(generation); };
const flushOwnership = app.editing!.session.flushOwnership.bind(app.editing!.session);
app.editing!.session.flushOwnership = async () => { counts.ownershipFlushCalls++; await ownershipFlushGate; return flushOwnership(); };
const flushController = app.flush.bind(app);
app.flush = async () => { counts.controllerFlushCalls++; return flushController(); };
const batch = (ids: string[]) => ({ successes: ids.map((id, inputIndex) => ({ inputIndex, document: docs.get(id)! })), failures: [] });
const testing = {
  waitForPdfFrames,
  share: shareTest,
  history: {
    calls: () => structuredClone(historyCalls),
    pdfReads: () => [...reads.values()].filter(read => read.id === 'pdf').length,
    async replacePdf() {
      const entry = app.getSnapshot().documents.find(doc => doc.id === 'pdf')!;
      const signal = new AbortController().signal;
      disk.set('pdf', pdfSample({ pages: 4 }));
      const read = await source.open(entry, { generation: 100, signal });
      await reader.reloadPdfCandidate(entry, read, signal, async () => {});
    },
    hold: (key: string) => {
      let release!: () => void;
      const promise = new Promise<void>(resolve => { release = resolve; });
      historyDelays.set(key, { promise, resolve: release });
    },
    release: (key: string) => { historyDelays.get(key)?.resolve(); historyDelays.delete(key); },
    fail: (key: string, fail: boolean) => { if (fail) historyFailures.add(key); else historyFailures.delete(key); },
  },
  searched: () => searched,
  app: () => app, snapshot: () => app.getSnapshot(), savedSession: () => saved, counts: () => structuredClone(counts), disk: (id: string) => [...disk.get(id)!],
  outline: () => structuredClone(latestOutline),
  failReveal: (fail: boolean) => { failReveal = fail; },
  open: (ids: string[]) => app.acceptBatch(batch(ids)), picker: (ids: string[]) => { picker = batch(ids); },
  publishFirstBatch: (id: string) => {
    const store = (app as unknown as { store: DocumentStore }).store;
    store.dispatch({ type: 'REGISTER_BATCH', batch: batch([id]), at: 1, activate: false });
    store.dispatch({ type: 'ACTIVATE', documentId: id, at: 2 });
  },
  command: (command: CommandIntent['command']) => commandHandler({ command, operationId: crypto.randomUUID() }),
  repeat: (id: string) => { const old = docs.get(id)!; docs.set(id, { ...old, registrationId: crypto.randomUUID() }); return app.acceptBatch(batch([id])); },
  samplePdf: (pages: number, scan = false) => { disk.set('pdf', pdfSample({ pages, scan })); },
  update: (id: string, text: string) => disk.set(id, encode(text)),
  htmlPreviews: {
    reportId, notesId,
    page: (id: string) => htmlPages.get(id),
    active: () => htmlPages.size,
    fail: (fail: boolean) => { failHtmlPreview = fail; },
    hold: (hold: boolean) => {
      if (hold) htmlCreateGate = new Promise(resolve => { releaseHtmlCreate = resolve; });
      else { releaseHtmlCreate?.(); htmlCreateGate = undefined; }
    },
    externalUpdate: (text: string) => {
      const snapshot = watch.snapshot;
      if (snapshot?.binding.documentId !== reportId || !watchWake) throw new Error('Report watch not ready');
      disk.set(reportId, encode(text)); changedHtml = true; diskRevision = crypto.randomUUID();
      const sequence = snapshot.sequence + 1;
      watch = { ...watch, snapshot: { ...snapshot, sequence, latestHint: 'changed' } };
      watchWake({ binding: snapshot.binding, sequence });
    },
  },
  buffer: (id: string) => { const buffer = app.editing!.session.buffers.get(id); return { text: buffer.state.doc.toString(), revision: buffer.revision, dirty: buffer.dirty, baseVersion: buffer.baseVersion }; },
  holdCommit: (hold: boolean) => { if (hold) holdCommit = new Promise(resolve => { releaseCommit = resolve; }); else { releaseCommit?.(); holdCommit = undefined; } },
  holdSession: (hold: boolean) => { if (hold) holdSession = new Promise(resolve => { releaseSession = resolve; }); else { releaseSession?.(); holdSession = undefined; } },
  holdRead: (id: string | null) => { if (id) { let release!: () => void; const task = new Promise<void>(resolve => { release = resolve; }); holdRead = { id, task, release }; } else { holdRead?.release(); holdRead = undefined; } },
  holdBaselineRelease: (hold: boolean) => { if (hold) baselineReleaseGate = new Promise(resolve => { releaseBaselines = resolve; }); else { releaseBaselines?.(); baselineReleaseGate = undefined; } },
  holdResourceClose: (hold: boolean) => { if (hold) resourceCloseGate = new Promise(resolve => { releaseResources = resolve; }); else { releaseResources?.(); resourceCloseGate = undefined; } },
  holdReaderClear: (hold: boolean) => { if (hold) readerClearGate = new Promise(resolve => { releaseReaderClear = resolve; }); else { releaseReaderClear?.(); readerClearGate = undefined; } },
  holdOwnershipFlush: (hold: boolean) => { if (hold) ownershipFlushGate = new Promise(resolve => { releaseOwnershipFlush = resolve; }); else { releaseOwnershipFlush?.(); ownershipFlushGate = undefined; } },
  hasBaseline: (baseVersion: string) => baselines.has(baseVersion), resourceTokens: () => [...resourceTokens],
  failResources: (fail: boolean) => { failResources = fail; },
  failRead: (id: string) => { failRead = id; }, failSession: (fail: boolean) => { failSession = fail; }, failFinish: (fail: boolean) => { failFinish = fail; }, unknownSave: (unknown: boolean) => { unknownSave = unknown; },
  externalReplacementOfPendingSave: (id: string) => {
    const attempt = [...attempts.values()].find(item => item.request.documentId === id && !item.result)!;
    disk.set(id, Uint8Array.from(attempt.chunks.flatMap(chunk => Array.from(chunk))));
    attempt.result = { documentId: id, saveOperationId: attempt.request.saveOperationId, status: 'conflict',
      conflictToken: attempt.request.sha256, disk: { size: attempt.request.byteLength, modifiedNs: '1', sha256: attempt.request.sha256 } };
  },
  watchedId: () => watch.snapshot?.binding.documentId,
  holdProbe: (hold: boolean) => {
    if (hold) holdProbe = new Promise(resolve => { releaseProbe = resolve; });
    else { releaseProbe?.(); holdProbe = undefined; }
  },
  watchedDocuments: () => [...watchedDocuments],
  removeWatchedFile: () => {
    const snapshot = watch.snapshot;
    if (!snapshot || !watchWake) throw new Error('File watch not ready');
    failRead = snapshot.binding.documentId;
    const sequence = snapshot.sequence + 1;
    watch = { ...watch, snapshot: { ...snapshot, sequence, latestHint: 'missing' } };
    watchWake({ binding: snapshot.binding, sequence });
  },
  chooseReplacement: (id: string) => { reselected = id; },
  reselect: (id: string) => { reselected = id; return app.reselect(); },
  reselection: () => reselection,
  holdReselect: (hold: boolean) => {
    if (hold) reselectGate = new Promise(resolve => { releaseReselect = resolve; });
    else { releaseReselect?.(); reselectGate = undefined; }
  },
  holdTransfer: (hold: boolean) => { if (hold) transferGate = new Promise(resolve => { releaseTransfer = resolve; }); else { releaseTransfer?.(); transferGate = undefined; } },
  holdSystemList: (hold: boolean) => { if (hold) listGate = new Promise(resolve => { releaseList = resolve; }); else { releaseList?.(); listGate = undefined; } },
  systemOpen: (ids: string[]) => { for (const id of ids) docs.set(id, { ...docs.get(id)!, registrationId: crypto.randomUUID() }); queue.push({ eventId: crypto.randomUUID(), sequence: ++eventSequence, origin: 'system', batch: batch(ids) }); wake(); },
  nativeClose: (id: string) => { gate ??= { pending: null, canceled: new Set(), allowed: false }; gate.pending = id; void app.requestClose(id); },
  finishAttempts: () => structuredClone(finishAttempts),
  cancelReply: (mode: 'normal' | 'reject' | 'hang') => { cancelReply = mode; }, holdNativeCommit: (hold: boolean) => { holdNativeCommit = hold; },
  releaseNativeCommits: () => { for (const held of heldNativeCommits.splice(0)) { if (gate?.pending === held.id) { gate.pending = null; gate.allowed = true; held.resolve(); } else held.reject(new ReaderFailure(readerError('TOKEN_EXPIRED', 'late-close'))); } },
  closeGate: () => gate ? { pending: gate.pending, canceled: [...gate.canceled], allowed: gate.allowed, held: heldNativeCommits.length } : null,
  loseCommitResult: (lose: boolean) => { lostAfterCommit = lose; },
  failFullscreenExit: (fail: boolean) => { failFullscreenExit = fail; }, retrySystem: () => wake(),
  systemFullscreen(actual: boolean) {
    fullscreen = { operationId: '', requested: actual, actual, confirmed: true };
    fullscreenHandler(fullscreen);
  },
  fullscreen: () => fullscreen, queue: () => queue.length,
};
Object.assign(window, { productTest: testing });
declare global { interface Window { productTest: typeof testing } }
