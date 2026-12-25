import type { EditorSelection } from '@codemirror/state';
import type { DocumentState } from './document-store';
import { isSourceOnly, type ViewState } from '../domain/document';
import type { DesktopClient } from '../native/desktop-client';
import { FullscreenCoordinator, type FullscreenTarget, type ReaderFullscreenStatus } from './fullscreen-coordinator';
import type { ProductReader } from './product-reader';

interface Snapshot {
  focus: HTMLElement | null;
  selection?: EditorSelection;
  view: ViewState | null;
}

/** Temporary presentation only: durable mode/layout preferences never change on entry. */
export function createReadingFullscreen(options: {
  root: HTMLElement; reader: ProductReader; client: DesktopClient;
  state(): DocumentState; closeLayers(): void;
  onState(status: ReaderFullscreenStatus): void;
  onError(error: unknown): void;
}): FullscreenCoordinator<Snapshot, ViewState | null> {
  const shell = () => options.root.querySelector<HTMLElement>('.app-shell')!;
  const current = (): FullscreenTarget | null => {
    const state = options.state(), id = state.activeDocumentId;
    if (!id) return null;
    const buffers = options.reader.editing?.session.buffers;
    const entry = state.documents.find(entry => entry.id === id);
    if (!entry || entry.kind !== 'pdf' && (!buffers || !buffers.has(id))) return null;
    return { documentId: id, generation: state.generation, bufferRevision: entry.kind === 'pdf' ? null : buffers!.get(id).revision };
  };
  let nativeFullscreen = false;
  let pendingFocus: AbortController | undefined;
  return new FullscreenCoordinator({ client: options.client,
    onError: options.onError,
    onState(status) {
      options.onState(status);
      // The green button and window shortcut leave the workspace layout intact.
      // Focus Mode has its own activation, including inside an existing fullscreen window.
      if (!status.actual || status.desired || status.target) pendingFocus?.abort();
      if (!status.confirmed || status.actual === nativeFullscreen) return;
      nativeFullscreen = status.actual === true;
      if (!nativeFullscreen || status.desired || status.target) return;
      const { activeDocumentId, generation } = options.state();
      if (!activeDocumentId) return;
      const focus = document.activeElement;
      const request = new AbortController();
      pendingFocus = request;
      void options.reader.waitReady(request.signal).then(() => {
        if (!request.signal.aborted && focus === document.activeElement && options.reader.isInteractive(activeDocumentId, generation)) {
          options.reader.editing?.workspace.focusDocument();
        }
      }, () => { /* A failed or superseded load has no document to focus. */ });
    },
    workspace: {
      current,
      capture() {
        const editor = options.reader.editing?.workspace.editor;
        return { focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
          selection: editor?.mounted ? editor.view.state.selection : undefined, view: options.reader.capture() };
      },
      showPreviewOnly() {
        shell().classList.add('reader-fullscreen');
        options.reader.editing?.workspace.setFullscreenPreview(true);
      },
      async ensurePreview(expected, signal) {
        options.root.getBoundingClientRect(); signal.throwIfAborted(); await options.reader.waitReady(signal);
        const target = current();
        if (!target || target.documentId !== expected.documentId || target.generation !== expected.generation || target.bufferRevision !== expected.bufferRevision) throw new DOMException('Preview changed', 'AbortError');
        return target;
      },
      activate() {
        shell().classList.add('reader-fullscreen');
        options.reader.editing?.workspace.focusDocument();
      },
      captureAnchor() { return options.reader.capture(); },
      async restore(snapshot, { sameDocument, anchor, target }) {
        shell().classList.remove('reader-fullscreen');
        options.reader.editing?.workspace.setFullscreenPreview(false);
        options.root.getBoundingClientRect();
        if (!sameDocument || current()?.documentId !== target.documentId) return;
        const editor = options.reader.editing?.workspace.editor;
        // A source-only editor stayed visible; keep its live cursor and scroll.
        if (editor?.mounted && editor.documentId === target.documentId && !(snapshot.view && isSourceOnly(snapshot.view.kind))) {
          if (snapshot.selection && snapshot.selection.ranges.every(range => range.to <= editor.view.state.doc.length)) editor.view.dispatch({ selection: snapshot.selection });
          const view = anchor ?? snapshot.view;
          if (view && 'sourceLine' in view) editor.sourceViewport.scrollTo(editor.sourceViewport.lineToY(view.sourceLine + view.sourceLineRatio), view.sourceX);
        }
        if (snapshot.focus?.isConnected) snapshot.focus.focus({ preventScroll: true });
      },
      closeOverlays: options.closeLayers,
    } });
}
