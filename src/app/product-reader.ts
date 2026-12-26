import type { DocumentEntry, ViewState } from '../domain/document';
import type { OutlineTarget } from '../domain/outline';
import type { ReaderError } from '../domain/errors';
import type { AuthorizedRead, DocumentSource, RendererFactory } from '../renderers/contracts';
import { domRendererSurface, RendererHost, type HostEvent } from './renderer-host';
import { LazyPreviewFindPanel } from './lazy-preview-find';
import { normalizeError } from '../domain/errors';
import type { PreviewSearchTarget } from '../search/contracts';
import type { PdfWorkspaceCommand } from '../ui/reading-workspace';
import type { DocumentHistoryContext } from '../ui/document-history-popup';
import { EditingRuntime, type EditingRuntimeOptions } from './editing-runtime';
import { appI18n, messageRef } from '../i18n/app';
import { errorMessageRef } from '../ui/messages';

export interface ProductReaderOptions {
  root: HTMLElement; source: DocumentSource; factory: RendererFactory;
  onEvent(event: HostEvent): void; onDiagnostic(error: ReaderError): void;
  editing?: Omit<EditingRuntimeOptions, 'root' | 'onEvent'>;
}
/** One product entry point; existing fixtures keep the legacy readonly mode. */
export class ProductReader {
  readonly editing?: EditingRuntime;
  private readonly binary: RendererHost;
  private active?: { entry: DocumentEntry; domainGeneration: number; binaryGeneration: number };
  private binaryGeneration = 0;
  private intent = 0;
  private ready = false;
  private readonly waiters = new Set<() => void>();
  private failure?: ReaderError;
  private readonly find?: LazyPreviewFindPanel;
  constructor(private readonly options: ProductReaderOptions) {
    if (options.editing) {
      this.find = new LazyPreviewFindPanel(document.body,appI18n,cause=>options.onDiagnostic(normalizeError(cause,'preview-find')));
      this.editing = new EditingRuntime({ ...options.editing, root: options.root, onEvent: event => options.onEvent(event),
        pdfHistory: id => this.pdfHistory(id),
        readPdfText: (id, signal) => this.binary.readRenderedText(id, signal),
        onPreviewChanged: () => this.find?.close(false), findPreview: id => this.findPreview(id), pdf: (id, command, value) => this.pdfCommand(id, command, value) });
    }
    this.binary = new RendererHost({ source: options.source, factory: options.factory,
      surface: domRendererSurface(this.editing?.workspace.previewRoot ?? options.root),
      onDiagnostic: options.onDiagnostic, onEvent: event => {
        const active = this.active;
        if (!active || active.binaryGeneration !== event.generation || active.entry.id !== event.documentId) return;
        if (event.type === 'ready') { this.find?.close(false); this.ready = true; this.failure = undefined; this.notify(); }
        if (event.type === 'failed') {
          this.ready = event.retainedBody && this.binary.isInteractive(event.documentId, event.generation);
          this.failure = event.error;
          // The editing workspace replaces the shell's error banner. A failed
          // first open has no committed adapter to publish a status of its own.
          if (!event.retainedBody && active.entry.kind === 'pdf') {
            this.editing?.workspace.setPreviewStatus({ documentId: event.documentId, failed: true, message: errorMessageRef(event.error) });
          }
          this.notify();
        }
        options.onEvent({ ...event, generation: active.domainGeneration });
      } });
    this.binary.subscribePreviewStatus(status => {
      if (!status || this.active?.entry.id !== status.documentId || this.active.binaryGeneration !== status.generation) return;
      const version = this.binary.historyVersion();
      this.editing?.workspace.setPreviewStatus({
        ...status,
        message: version === null ? undefined : messageRef('documentHistory.version', { version }),
      });
    });
  }
  async activate(entry: DocumentEntry, generation: number): Promise<void> { return this.load(entry, generation, false); }
  async reload(entry: DocumentEntry, generation: number): Promise<void> { return this.load(entry, generation, true); }
  private pdfHistory(id: string): DocumentHistoryContext | undefined {
    const active = this.active, editing = this.options.editing, entry = editing?.entryFor(id);
    if (!active || !editing || active.entry.id !== id || entry?.kind !== 'pdf' || !entry.registrationId) return;
    const registrationId = entry.registrationId;
    const current = () => this.active === active && editing.entryFor(id)?.registrationId === registrationId;
    return {
      binding: { documentId: id, registrationId }, client: editing.textClient, current,
      pdf: {
        selected: this.binary.historyVersion(),
        preview: async (version, signal) => {
          const generation = ++this.binaryGeneration;
          active.binaryGeneration = generation;
          await this.binary.reload(entry, generation, {
            historyVersion: version, signal,
            async beforeCommit() {
              if (!current()) throw new DOMException('Superseded PDF', 'AbortError');
            },
          });
          if (generation !== active.binaryGeneration) throw new DOMException('Superseded PDF', 'AbortError');
        },
      },
    };
  }
  async reloadPdfCandidate(entry: DocumentEntry, read: AuthorizedRead, signal: AbortSignal, beforeCommit: () => Promise<void>): Promise<void> {
    const active = this.active;
    if (!active || active.entry.id !== entry.id || entry.kind !== 'pdf') { await read.dispose(); throw new DOMException('Superseded PDF', 'AbortError'); }
    this.ready = this.binary.isInteractive(entry.id, active.binaryGeneration);
    const generation = ++this.binaryGeneration;
    active.binaryGeneration = generation;
    this.editing?.workspace.setPdfHistoryBusy(true);
    try {
      await this.binary.reloadCandidate(entry, generation, read, beforeCommit, signal);
    } finally {
      if (this.active === active && generation === active.binaryGeneration) this.editing?.workspace.setPdfHistoryBusy(false);
    }
  }
  private async load(entry: DocumentEntry, generation: number, reload: boolean): Promise<void> {
    this.find?.close(false);
    const intent = ++this.intent;
    this.ready = false; this.failure = undefined;
    this.active = { entry, domainGeneration: generation, binaryGeneration: ++this.binaryGeneration };
    if (this.editing && entry.kind !== 'pdf') {
      this.binary.clear(this.binaryGeneration);
      await this.editing.activate(entry, generation);
    } else {
      if (this.editing) {
        const presentation = this.editing.workspace.setDocument(entry);
        if (!presentation.accepted) throw new Error(presentation.reason);
        if (!reload) this.editing.workspace.setPreviewStatus(null);
        await this.editing.clear();
        if (intent !== this.intent) return;
      }
      if (intent !== this.intent) return;
      this.editing?.workspace.setPdfHistoryBusy(true);
      try {
        await (reload ? this.binary.reload(entry, this.binaryGeneration) : this.binary.activate(entry, this.binaryGeneration));
      } finally {
        if (intent === this.intent) this.editing?.workspace.setPdfHistoryBusy(false);
      }
    }
  }
  capture(): ViewState | null {
    if (!this.active) return null;
    if ((!this.editing || this.active.entry.kind === 'pdf') && !this.binary.isInteractive(this.active.entry.id, this.active.binaryGeneration)) return null;
    return this.editing ? this.active.entry.kind === 'pdf'
      ? this.editing.workspace.captureView(this.binary.capture()) : this.editing.capture() : this.binary.capture();
  }
  pdfDiskRevision(): string | null { return this.active?.entry.kind === 'pdf' ? this.binary.diskRevision() : null; }
  navigate(target: OutlineTarget): Promise<void> {
    return this.editing && this.active?.entry.kind !== 'pdf' ? this.editing.navigate(target) : this.binary.navigate(target);
  }
  isInteractive(documentId: string, generation: number): boolean {
    if (!this.editing) return this.binary.isInteractive(documentId, generation);
    const active = this.active;
    if (!active || active.entry.id !== documentId || active.domainGeneration !== generation) return false;
    return this.editing && active.entry.kind !== 'pdf' ? this.editing.isInteractive(documentId, generation)
      : this.binary.isInteractive(documentId, active.binaryGeneration);
  }
  getSearchTarget(): PreviewSearchTarget | null {
    return this.editing && this.active?.entry.kind !== 'pdf' ? this.editing.getSearchTarget() : this.binary.getSearchTarget();
  }
  findPreview(documentId: string): void {
    if (this.active?.entry.id !== documentId) return;
    const target = this.getSearchTarget();
    if (target) this.find?.open(target, this.editing?.workspace.previewFindSession); else this.editing?.workspace.showFeedback('当前预览尚未就绪，暂不可检索。');
  }
  closeFind(): void { this.find?.close(false); }
  cancelInitialPdf(): Promise<void> | undefined {
    if (this.active?.entry.kind !== 'pdf') return;
    return this.binary.cancelInitialPdf();
  }
  private async pdfCommand(documentId: string, command: PdfWorkspaceCommand, value?: number): Promise<void> {
    if (this.active?.entry.id !== documentId || this.active.entry.kind !== 'pdf') return;
    const result = await this.binary.command(command === 'go-to-page' ? { type: command, page: value ?? 1 }
      : command === 'set-zoom' ? { type: command, value: value ?? 1 } : { type: command });
    if (!result.accepted) throw new Error(result.reason);
  }
  /** Legacy renderer contexts have their own generation, as do text preview contexts. */
  isRendererInteractive(documentId: string, generation: number): boolean {
    return this.editing && this.active?.entry.kind !== 'pdf' ? this.editing.isPreviewInteractive(documentId, generation)
      : this.binary.isRendererInteractive(documentId, generation);
  }
  async waitReady(signal: AbortSignal): Promise<void> {
    if (this.editing && this.active?.entry.kind !== 'pdf') return this.editing.waitReady(signal);
    while (!this.ready) {
      signal.throwIfAborted();
      if (this.failure) throw this.failure;
      if (!this.active) throw new DOMException('No preview', 'AbortError');
      await new Promise<void>((resolve, reject) => {
        const done = () => { signal.removeEventListener('abort', abort); this.waiters.delete(done); resolve(); };
        const abort = () => { this.waiters.delete(done); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true }); this.waiters.add(done);
      });
    }
  }
  private notify(): void { for (const waiter of [...this.waiters]) waiter(); }
  async clear(_generation: number): Promise<void> {
    this.find?.close(false);
    const intent = ++this.intent;
    this.active = undefined; this.ready = false; this.binary.clear(++this.binaryGeneration);
    await this.editing?.clear();
    if (intent !== this.intent) return;
    this.editing?.workspace.setDocument(null); this.notify();
  }
  async dispose(): Promise<void> {
    this.find?.dispose(); this.intent++; this.active = undefined; await this.binary.dispose(); await this.editing?.dispose(); this.notify();
  }
}
