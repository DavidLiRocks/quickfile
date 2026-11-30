import type { DiagramTheme } from './cache';

export type DiagramState = 'pending' | 'rendering' | 'ready' | 'error' | 'unsupported' | 'cancelled';
export interface DiagramViewerOptions {
  label: string;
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
  private disposed = false;
  private state: DiagramState = 'pending';
  private sourceMode = false;

  constructor(readonly element: HTMLElement, private readonly options: DiagramViewerOptions) {
    this.doc = element.ownerDocument;
    element.classList.add('ff-diagram');
    element.setAttribute('role', 'group'); element.setAttribute('aria-label', options.label);
    this.toolbar = this.doc.createElement('div'); this.toolbar.className = 'ff-diagram-toolbar';
    const label = this.doc.createElement('span'); label.className = 'ff-diagram-label'; label.textContent = options.label;
    this.expand = this.button('放大查看', () => this.openModal());
    this.expand.dataset.diagramAction = 'expand';
    this.sourceButton = this.button('查看源码', () => this.toggleSource());
    this.retryButton = this.button('重试图表', () => options.retry()); this.retryButton.hidden = true;
    this.toolbar.append(label, this.expand, this.sourceButton, this.retryButton);
    this.status = this.doc.createElement('div'); this.status.className = 'ff-diagram-status'; this.status.setAttribute('role', 'status');
    this.surface = this.doc.createElement('div'); this.surface.className = 'ff-diagram-surface';
    this.code = this.doc.createElement('pre'); this.code.className = 'ff-diagram-source'; this.code.hidden = true;
    const code = this.doc.createElement('code'); code.textContent = options.source; this.code.append(code);
    element.replaceChildren(this.toolbar, this.status, this.surface, this.code);
    this.setState('pending', '进入可见区域后渲染图表');
  }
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
    if (state === 'error' || state === 'unsupported') { this.sourceMode = true; this.element.style.minHeight = ''; }
    this.refresh(); this.options.layoutChanged();
  }
  setImage(image: HTMLImageElement): void {
    if (this.disposed) return;
    this.image = image; image.className = 'ff-diagram-image'; image.alt = this.options.label;
    this.element.style.minHeight = ''; this.surface.style.minHeight = '';
    this.surface.replaceChildren(image); this.refresh(); this.options.layoutChanged();
  }
  /** Preserve measured geometry while releasing decoded/offscreen resources. */
  removeImage(restoreFocus = true): void {
    this.closeModal?.(restoreFocus);
    if (this.image && !this.sourceMode) this.element.style.minHeight = `${Math.max(180, this.element.getBoundingClientRect().height)}px`;
    this.image?.remove(); this.image = undefined; this.refresh();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.closeModal?.(false); this.image?.remove(); this.image = undefined;
    this.element.replaceChildren(); this.element.classList.remove('ff-diagram');
    this.element.removeAttribute('role'); this.element.removeAttribute('aria-label'); this.element.removeAttribute('aria-busy');
    this.element.style.minHeight = ''; delete this.element.dataset.diagramState; delete this.element.dataset.theme;
  }
  private button(label: string, action: () => void): HTMLButtonElement {
    const button = this.doc.createElement('button'); button.type = 'button'; button.textContent = label;
    button.setAttribute('aria-label', `${this.options.label}：${label}`);
    button.addEventListener('click', () => { if (!this.disposed) action(); }); return button;
  }
  private refresh(): void {
    // Keep the stable trigger focusable while its image is replaced. A native
    // disabled button would eject restored focus to BODY in WebKit.
    this.expand.setAttribute('aria-disabled', String(!this.image || this.sourceMode));
    this.sourceButton.textContent = this.sourceMode ? '返回图表' : '查看源码';
    this.sourceButton.setAttribute('aria-label', `${this.options.label}：${this.sourceMode ? '返回图表' : '查看源码'}`);
    this.sourceButton.setAttribute('aria-pressed', String(this.sourceMode));
    this.code.hidden = !this.sourceMode; this.surface.hidden = this.sourceMode;
  }
  private toggleSource(): void {
    this.sourceMode = !this.sourceMode; this.element.style.minHeight = '';
    this.refresh(); this.options.sourceChanged(this.sourceMode); this.options.layoutChanged();
  }
  private openModal(): void {
    const image = this.image;
    if (!image || this.modal || this.disposed) return;
    const dialog = this.doc.createElement('dialog'); dialog.className = 'ff-diagram-modal';
    dialog.setAttribute('aria-label', `${this.options.label}：放大查看`); dialog.dataset.theme = this.element.dataset.theme;
    const controls = this.doc.createElement('div'); controls.className = 'ff-diagram-modal-controls';
    const zoomLabel = this.doc.createElement('label'); zoomLabel.textContent = '缩放';
    const range = this.doc.createElement('input'); range.type = 'range'; range.min = '50'; range.max = '200'; range.step = '1'; range.value = '100';
    range.setAttribute('aria-label', '图表缩放百分比'); const value = this.doc.createElement('output'); value.textContent = '100%';
    zoomLabel.append(range, value);
    const viewport = this.doc.createElement('div'); viewport.className = 'ff-diagram-modal-viewport'; viewport.tabIndex = 0; viewport.setAttribute('aria-label', '可滚动的放大图表');
    const source = this.doc.createElement('pre'); source.className = 'ff-diagram-source'; source.textContent = this.options.source; source.hidden = true;
    let fitMode = true; let sourceMode = false; let closed = false;
    const applyScale = (ratio: number) => {
      const percent = Math.round(ratio * 1000) / 10;
      range.value = String(Math.min(200, Math.max(50, Math.round(percent))));
      value.textContent = fitMode ? `适窗 ${percent}%` : `${percent}%`;
      range.setAttribute('aria-valuetext', fitMode ? `适合窗口，实际缩放 ${percent}%；手动缩放范围 50% 至 200%` : `${percent}%`);
      fitButton.setAttribute('aria-pressed', String(fitMode));
      image.style.width = `${Math.max(1, image.naturalWidth) * ratio}px`;
      image.style.height = 'auto';
    };
    const scale = (percent: number) => {
      fitMode = false; applyScale(Math.min(200, Math.max(50, Math.round(percent))) / 100);
    };
    const fit = () => {
      fitMode = true;
      const style = getComputedStyle(viewport);
      const width = viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height = viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      // Fit is independent of the manual 50–200% range, and uses the actual
      // viewport left after the wrapping toolbar, padding and scrollbars.
      applyScale(Math.max(0, Math.min(2, width / Math.max(1, image.naturalWidth), height / Math.max(1, image.naturalHeight))));
      viewport.scrollTop = 0; viewport.scrollLeft = 0;
    };
    const fitButton = this.button('适合窗口', fit);
    const sourceButton = this.button('查看源码', () => {
      sourceMode = !sourceMode; image.hidden = sourceMode; source.hidden = !sourceMode;
      sourceButton.textContent = sourceMode ? '返回图表' : '查看源码';
      sourceButton.setAttribute('aria-label', `${this.options.label}：${sourceButton.textContent}`);
      sourceButton.setAttribute('aria-pressed', String(sourceMode));
      if (!sourceMode && fitMode) fit();
    });
    const close = this.button('关闭放大视图', () => cleanup());
    controls.append(zoomLabel, fitButton, sourceButton, close); viewport.append(source); dialog.append(controls, viewport);
    // Moving the same image preserves a single SVG decoded-node reservation.
    if (!this.options.reserveModal(countDomNodes(dialog) + 1)) {
      this.status.textContent = '文档节点预算不足，无法打开放大视图。'; return;
    }
    const height = this.surface.getBoundingClientRect().height; this.surface.style.minHeight = `${height}px`;
    viewport.prepend(image); this.doc.body.append(dialog); this.modal = dialog;
    const previousStyle = image.getAttribute('style');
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
      dialog.close(); dialog.remove(); this.modal = undefined; this.closeModal = undefined;
      image.hidden = false;
      if (previousStyle === null) image.removeAttribute('style'); else image.setAttribute('style', previousStyle);
      if (!this.disposed && this.image === image) this.surface.append(image);
      this.surface.style.minHeight = ''; this.options.reserveModal(0); this.options.modalClosed();
      const trigger = this.element.querySelector<HTMLButtonElement>('button[data-diagram-action="expand"]');
      if (restoreFocus && !this.disposed && trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
    this.closeModal = cleanup;
    range.addEventListener('input', () => scale(Number(range.value)));
    dialog.addEventListener('keydown', onKey);
    dialog.addEventListener('cancel', event => { event.preventDefault(); cleanup(); });
    dialog.addEventListener('close', () => cleanup());
    try { dialog.showModal(); fit(); close.focus({ preventScroll: true }); }
    catch { cleanup(); this.status.textContent = '当前环境无法打开放大视图。'; }
  }
}
