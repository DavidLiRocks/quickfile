import type { DiagramTheme } from './cache';
import { icon, type IconName } from '../../ui/icons';
import { I18nService } from '../../i18n/service';

export type DiagramState = 'pending' | 'rendering' | 'ready' | 'error' | 'unsupported' | 'cancelled';
export interface DiagramViewerOptions {
  label: string | (() => string);
  i18n?: I18nService;
  source: string;
  sourceChanged(showing: boolean): void;
  retry(): void;
  layoutChanged(): void;
  reserveModal(nodes: number): boolean;
  modalClosed(): void;
}
export function countDomNodes(root: Node): number {
  const walker = root.ownerDocument!.createTreeWalker(root, 0xFFFFFFFF);
  let nodes = 0; while (walker.nextNode()) nodes++;
  return nodes;
}

/** All author content is text or a sanitized Blob image; upstream SVG never enters this DOM. */
export class DiagramViewer {
  private readonly doc: Document;
  private readonly toolbar: HTMLDivElement;
  private readonly status: HTMLDivElement;
  private readonly surface: HTMLDivElement;
  private readonly code: HTMLPreElement;
  private readonly expand: HTMLButtonElement;
  private readonly sourceButton: HTMLButtonElement;
  private readonly retryButton: HTMLButtonElement;
  private image?: HTMLImageElement;
  private modal?: HTMLDialogElement;
  private closeModal?: (restoreFocus?: boolean) => void;
  private replaceModalImage?: (image: HTMLImageElement) => void;
  private relabelModal?: () => void;
  private readonly i18n: I18nService;
  private readonly unlocale: () => void;
  private readonly labelNode: HTMLSpanElement;
  private disposed = false;
  private state: DiagramState = 'pending';
  private sourceMode = false;

  constructor(readonly element: HTMLElement, private readonly options: DiagramViewerOptions) {
    this.doc = element.ownerDocument;
    this.i18n = options.i18n ?? new I18nService({ languages: navigator.languages });
    element.classList.add('qf-diagram');
    element.setAttribute('role', 'group'); element.setAttribute('aria-label', this.label);
    this.toolbar = this.doc.createElement('div'); this.toolbar.className = 'qf-diagram-toolbar';
    const label = this.labelNode = this.doc.createElement('span'); label.className = 'qf-diagram-label'; label.textContent = this.label;
    this.expand = this.button(this.i18n.message('diagram.expand'), 'fullscreen', () => this.openModal());
    this.expand.dataset.diagramAction = 'expand';
    this.sourceButton = this.button(this.i18n.message('diagram.source'), 'source', () => this.toggleSource());
    this.sourceButton.dataset.diagramAction = 'source';
    this.retryButton = this.button(this.i18n.message('common.retry'), 'reload', () => options.retry()); this.retryButton.hidden = true;
    this.toolbar.append(label, this.expand, this.sourceButton, this.retryButton);
    this.status = this.doc.createElement('div'); this.status.className = 'qf-diagram-status'; this.status.setAttribute('role', 'status');
    this.surface = this.doc.createElement('div'); this.surface.className = 'qf-diagram-surface';
    this.code = this.doc.createElement('pre'); this.code.className = 'qf-diagram-source'; this.code.hidden = true;
    const code = this.doc.createElement('code'); code.textContent = options.source; this.code.append(code);
    element.replaceChildren(this.toolbar, this.status, this.surface, this.code);
    this.setState('pending', this.i18n.message('diagram.visibleHint'));
    this.unlocale = this.i18n.subscribe(() => { this.refresh(); this.relabelModal?.(); });
  }
  private get label(): string { return typeof this.options.label === 'function' ? this.options.label() : this.options.label; }
  get showingSource(): boolean { return this.sourceMode; }
  get modalOpen(): boolean { return !!this.modal; }
  get nodeCount(): number { return countDomNodes(this.element); }
  showDiagram(): void { this.sourceMode = false; this.element.style.minHeight = ''; this.refresh(); }
  setTheme(theme: DiagramTheme): void { this.element.dataset.theme = theme; if (this.modal) this.modal.dataset.theme = theme; }
  setState(state: DiagramState, message: string): void {
    if (this.disposed) return;
    this.state = state; this.element.dataset.diagramState = state;
    this.element.setAttribute('aria-busy', String(state === 'rendering'));
    this.status.textContent = message;
    this.retryButton.hidden = !['error', 'unsupported'].includes(state);
    if ((state === 'error' || state === 'unsupported') && !this.image) { this.sourceMode = true; this.element.style.minHeight = ''; }
    this.refresh(); this.options.layoutChanged();
  }
  setImage(image: HTMLImageElement): void {
    if (this.disposed) return;
    this.image = image; image.className = 'qf-diagram-image'; image.alt = this.label;
    // Limit downscaling in the reading column (15px labels stay near 12px).
    // The modal has independent zoom controls.
    image.style.setProperty('--diagram-min-width', `${image.naturalWidth * .8}px`);
    this.element.style.minHeight = ''; this.surface.style.minHeight = '';
    if (this.replaceModalImage) this.replaceModalImage(image); else this.surface.replaceChildren(image);
    this.refresh(); this.options.layoutChanged();
  }
  /** Preserve measured geometry while releasing decoded/offscreen resources. */
  removeImage(restoreFocus = true): void {
    this.closeModal?.(restoreFocus);
    if (this.image && !this.sourceMode) this.element.style.minHeight = `${Math.max(180, this.element.getBoundingClientRect().height)}px`;
    this.image?.remove(); this.image = undefined; this.refresh();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.unlocale(); if (!this.options.i18n) this.i18n.dispose(); this.closeModal?.(false); this.image?.remove(); this.image = undefined;
    this.element.replaceChildren(); this.element.classList.remove('qf-diagram');
    this.element.removeAttribute('role'); this.element.removeAttribute('aria-label'); this.element.removeAttribute('aria-busy');
    this.element.style.minHeight = ''; delete this.element.dataset.diagramState; delete this.element.dataset.theme;
  }
  private button(label: string, glyph: IconName, action: () => void): HTMLButtonElement {
    const button = this.doc.createElement('button'); button.type = 'button'; this.buttonIcon(button, glyph, label);
    button.addEventListener('click', () => { if (!this.disposed) action(); }); return button;
  }
  private buttonIcon(button: HTMLButtonElement, glyph: IconName, label: string): void {
    if (button.dataset.glyph !== glyph) { button.replaceChildren(icon(glyph)); button.dataset.glyph = glyph; }
    button.title = label; button.setAttribute('aria-label', this.i18n.message('diagram.controls', { diagram: this.label, action: label }));
  }
  private refresh(): void {
    this.labelNode.textContent = this.label; this.element.setAttribute('aria-label', this.label); if (this.image) this.image.alt = this.label;
    this.buttonIcon(this.expand, 'fullscreen', this.i18n.message('diagram.expand'));
    this.buttonIcon(this.retryButton, 'reload', this.i18n.message('common.retry'));
    // Keep the stable trigger focusable while its image is replaced. A native
    // disabled button would eject restored focus to BODY in WebKit.
    this.expand.setAttribute('aria-disabled', String(!this.image || this.sourceMode));
    this.buttonIcon(this.sourceButton, this.sourceMode ? 'diagram' : 'source', this.sourceMode ? this.i18n.message('diagram.rendered') : this.i18n.message('diagram.source'));
    this.sourceButton.setAttribute('aria-pressed', String(this.sourceMode));
    this.code.hidden = !this.sourceMode; this.surface.hidden = this.sourceMode;
  }
  private toggleSource(): void {
    this.sourceMode = !this.sourceMode; this.element.style.minHeight = '';
    this.refresh(); this.options.sourceChanged(this.sourceMode); this.options.layoutChanged();
  }
  private openModal(): void {
    const initialImage = this.image;
    if (!initialImage || this.modal || this.disposed) return;
    let image: HTMLImageElement = initialImage;
    const dialog = this.doc.createElement('dialog'); dialog.className = 'qf-diagram-modal';
    dialog.setAttribute('aria-label', this.i18n.message('diagram.controls', { diagram: this.label, action: this.i18n.message('diagram.expand') })); dialog.dataset.theme = this.element.dataset.theme;
    const controls = this.doc.createElement('div'); controls.className = 'qf-diagram-modal-controls';
    const zoomLabel = this.doc.createElement('label'); zoomLabel.className = 'qf-diagram-zoom';
    const range = this.doc.createElement('input'); range.type = 'range'; range.min = '10'; range.max = '400'; range.step = '1'; range.value = '100';
    range.setAttribute('aria-label', this.i18n.message('diagram.zoomPercent')); const value = this.doc.createElement('output'); value.textContent = '100%';
    zoomLabel.append(range, value);
    const viewport = this.doc.createElement('div'); viewport.className = 'qf-diagram-modal-viewport'; viewport.tabIndex = 0; viewport.setAttribute('aria-label', this.i18n.message('diagram.viewport'));
    viewport.setAttribute('aria-description', this.i18n.message('diagram.help'));
    const source = this.doc.createElement('pre'); source.className = 'qf-diagram-source'; source.textContent = this.options.source; source.hidden = true;
    let fitMode = true; let sourceMode = false; let closed = false, currentScale = 1;
    let gestureActive = false, gestureScale = 1;
    const applyScale = (ratio: number) => {
      const percent = Math.round(ratio * 1000) / 10;
      currentScale = ratio; range.value = String(Math.min(400, Math.max(10, Math.round(percent))));
      value.textContent = this.i18n.number(ratio, { style: 'percent', maximumFractionDigits: 1 }); value.title = fitMode ? this.i18n.message('diagram.fit') : this.i18n.message('diagram.zoomPercent');
      range.setAttribute('aria-valuetext', fitMode ? this.i18n.message('diagram.fitValue', { percent }) : `${percent}%`);
      fitButton.setAttribute('aria-pressed', String(fitMode));
      image.style.width = `${Math.max(1, image.naturalWidth) * ratio}px`;
      image.style.height = 'auto';
    };
    const scale = (percent: number, x?: number, y?: number) => {
      if (sourceMode) return;
      const rect = image.getBoundingClientRect(), box = viewport.getBoundingClientRect();
      const clientX = x ?? box.left + viewport.clientWidth / 2, clientY = y ?? box.top + viewport.clientHeight / 2;
      const anchorX = (clientX - rect.left) / Math.max(1, rect.width), anchorY = (clientY - rect.top) / Math.max(1, rect.height);
      fitMode = false; applyScale(Math.min(400, Math.max(10, Math.round(percent))) / 100);
      const next = image.getBoundingClientRect();
      viewport.scrollLeft += next.left + anchorX * next.width - clientX;
      viewport.scrollTop += next.top + anchorY * next.height - clientY;
    };
    const fit = () => {
      fitMode = true;
      const style = getComputedStyle(viewport);
      const width = viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      // Fit is independent of the manual 10–400% range, and uses the actual
      // viewport left after the wrapping toolbar, padding and scrollbars.
      applyScale(Math.max(0, Math.min(2, width / Math.max(1, image.naturalWidth), height / Math.max(1, image.naturalHeight))));
      viewport.scrollTop = 0; viewport.scrollLeft = 0;
    };
    const fitButton = this.button(this.i18n.message('diagram.fit'), 'fit', fit);
    const sourceButton = this.button(this.i18n.message('diagram.source'), 'source', () => {
      gestureActive = false;
      sourceMode = !sourceMode; image.hidden = sourceMode; source.hidden = !sourceMode;
      this.buttonIcon(sourceButton, sourceMode ? 'diagram' : 'source', sourceMode ? this.i18n.message('diagram.rendered') : this.i18n.message('diagram.source'));
      sourceButton.setAttribute('aria-pressed', String(sourceMode));
      if (!sourceMode && fitMode) fit();
    });
    const close = this.button(this.i18n.message('diagram.close'), 'remove', () => cleanup()); close.className = 'qf-diagram-modal-close';
    const zoomOut = this.button(this.i18n.message('diagram.zoomOut'), 'zoom-out', () => scale(currentScale * 100 / 1.2));
    const zoomIn = this.button(this.i18n.message('diagram.zoomIn'), 'zoom-in', () => scale(currentScale * 100 * 1.2));
    this.relabelModal = () => {
      dialog.dir = this.i18n.snapshot().direction;
      dialog.setAttribute('aria-label', this.i18n.message('diagram.controls', { diagram: this.label, action: this.i18n.message('diagram.expand') }));
      range.setAttribute('aria-label', this.i18n.message('diagram.zoomPercent')); viewport.setAttribute('aria-label', this.i18n.message('diagram.viewport')); viewport.setAttribute('aria-description', this.i18n.message('diagram.help'));
      this.buttonIcon(fitButton, 'fit', this.i18n.message('diagram.fit')); this.buttonIcon(close, 'remove', this.i18n.message('diagram.close'));
      this.buttonIcon(zoomOut, 'zoom-out', this.i18n.message('diagram.zoomOut')); this.buttonIcon(zoomIn, 'zoom-in', this.i18n.message('diagram.zoomIn'));
      this.buttonIcon(sourceButton, sourceMode ? 'diagram' : 'source', this.i18n.message(sourceMode ? 'diagram.rendered' : 'diagram.source')); applyScale(currentScale);
    };
    const zoomControls = this.doc.createElement('div'); zoomControls.className = 'qf-diagram-zoom-controls';
    zoomControls.append(zoomOut, zoomLabel, zoomIn);
    const modalActions = this.doc.createElement('div'); modalActions.className = 'qf-diagram-modal-actions';
    modalActions.append(fitButton, sourceButton, close);
    controls.append(zoomControls, modalActions); viewport.append(source); dialog.append(controls, viewport);
    // Moving the same image preserves a single SVG decoded-node reservation.
    if (!this.options.reserveModal(countDomNodes(dialog) + 1)) {
      this.status.textContent = this.i18n.message('error.diagram_document_node_limit'); return;
    }
    const height = this.surface.getBoundingClientRect().height; this.surface.style.minHeight = `${height}px`;
    viewport.prepend(image); this.doc.body.append(dialog); this.modal = dialog;
    let previousStyle = image.getAttribute('style');
    this.replaceModalImage = next => {
      const old = image!, rect = old.getBoundingClientRect(), box = viewport.getBoundingClientRect();
      const x = (box.left + viewport.clientWidth / 2 - rect.left) / Math.max(1, rect.width), y = (box.top + viewport.clientHeight / 2 - rect.top) / Math.max(1, rect.height);
      previousStyle = next.getAttribute('style'); image = next; next.hidden = sourceMode; old.replaceWith(next); applyScale(currentScale);
      const after = next.getBoundingClientRect(); viewport.scrollLeft += after.left + x * after.width - (box.left + viewport.clientWidth / 2);
      viewport.scrollTop += after.top + y * after.height - (box.top + viewport.clientHeight / 2);
    };
    const observer = new ResizeObserver(() => { if (fitMode && !sourceMode) fit(); }); observer.observe(viewport);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cleanup(); return; }
      if (event.key !== 'Tab') return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>('button,input,[tabindex="0"]')].filter(node => !node.hidden && !(node as HTMLButtonElement).disabled);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && this.doc.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && this.doc.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    const cleanup = (restoreFocus = true) => {
      if (closed) return; closed = true;
      observer.disconnect(); dialog.removeEventListener('keydown', onKey);
      dialog.close(); dialog.remove(); this.modal = undefined; this.closeModal = undefined; this.replaceModalImage = undefined; this.relabelModal = undefined;
      image.hidden = false;
      if (previousStyle === null) image.removeAttribute('style'); else image.setAttribute('style', previousStyle);
      if (!this.disposed && this.image === image) this.surface.append(image);
      this.surface.style.minHeight = ''; this.options.reserveModal(0); this.options.modalClosed();
      const trigger = this.element.querySelector<HTMLButtonElement>('button[data-diagram-action="expand"]');
      if (restoreFocus && !this.disposed && trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
    this.closeModal = cleanup;
    range.addEventListener('input', () => scale(Number(range.value)));
    viewport.addEventListener('wheel', event => {
      if (sourceMode) return;
      // One native pinch can also emit wheel events. The GestureEvent stream
      // owns that pinch until gestureend, avoiding double zoom and stray pans.
      if (gestureActive) { event.preventDefault(); return; }
      // Plain wheel includes two-finger trackpad movement: let the scroll
      // container pan naturally in both axes, without guessing the device.
      if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
      event.preventDefault(); const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
      scale(currentScale * 100 * Math.exp(-Math.max(-500, Math.min(500, pixels)) * .002), event.clientX, event.clientY);
    }, { passive: false });
    // Safari emits GestureEvents for trackpad pinch instead of ctrl+wheel.
    viewport.addEventListener('gesturestart', event => {
      if (sourceMode) return;
      event.preventDefault(); gestureActive = true; gestureScale = currentScale;
    }, { passive: false });
    viewport.addEventListener('gesturechange', event => {
      const gesture = event as Event & { scale: number; clientX: number; clientY: number };
      if (!gestureActive || sourceMode || !Number.isFinite(gesture.scale) || gesture.scale <= 0) return;
      event.preventDefault(); scale(gestureScale * gesture.scale * 100, gesture.clientX, gesture.clientY);
    }, { passive: false });
    // The pointer may have moved over the toolbar when the pinch finishes.
    dialog.addEventListener('gestureend', event => {
      if (!gestureActive) return;
      event.preventDefault(); gestureActive = false;
    }, { capture: true, passive: false });
    dialog.addEventListener('keydown', onKey);
    dialog.addEventListener('cancel', event => { event.preventDefault(); cleanup(); });
    dialog.addEventListener('close', () => cleanup());
    try { dialog.showModal(); fit(); this.relabelModal(); close.focus({ preventScroll: true }); }
    catch { cleanup(); this.status.textContent = this.i18n.message('common.failed'); }
  }
}
