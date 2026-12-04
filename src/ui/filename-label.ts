/** The viewport owns ellipsis; only the inner text moves. Geometry is measured
 * after hover actions have taken their share of the row. */
export class FilenameLabel {
  readonly node = document.createElement('span');
  private readonly text = document.createElement('span');
  private readonly measure = document.createElement('span');
  private timer?: ReturnType<typeof setTimeout>;
  private animation?: Animation;
  private hovered = false;
  private paused = false;
  private pathMode = false;
  private selectingPath = false;
  private measureFrame = 0;
  private disposed = false;
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly observer: ResizeObserver;
  constructor() {
    this.node.className = 'filename-label'; this.text.className = 'filename-text'; this.measure.className = 'filename-measure'; this.measure.setAttribute('aria-hidden', 'true'); this.node.append(this.text, this.measure);
    this.node.addEventListener('pointerenter', () => { this.hovered = true; this.restart(); });
    this.node.addEventListener('pointerleave', () => { this.hovered = false; this.selectingPath = false; this.reset(); });
    this.node.addEventListener('mousedown', event => {
      if (!this.pathMode || event.button !== 0) return;
      this.selectingPath = true; this.reset();
      if (event.detail === 3) event.preventDefault();
    });
    this.node.addEventListener('click', event => {
      if (this.pathMode && event.button === 0 && event.detail === 3) this.node.ownerDocument.getSelection()?.selectAllChildren(this.text);
    });
    this.observer = new ResizeObserver(() => {
      if (this.measureFrame || this.disposed) return;
      // Updating the basename width can resize an observed ancestor. Perform
      // that write in the next frame rather than inside ResizeObserver delivery.
      this.measureFrame = requestAnimationFrame(() => { this.measureFrame = 0; this.restart(); });
    }); this.observer.observe(this.node); this.observer.observe(this.measure);
    document.addEventListener('qf-interaction', this.interaction); this.reduced.addEventListener('change', this.restart);
    document.fonts?.addEventListener('loadingdone', this.restart);
  }
  set(name: string, path: string): void {
    if (this.text.textContent !== name) { this.text.textContent = name; this.measure.textContent = name; this.restart(); }
    this.node.title = `${name}\n${path}`;
  }
  setPath(path: string): void {
    this.pathMode = true;
    this.node.classList.add('path-label');
    if (this.text.textContent !== path) {
      const split = path.lastIndexOf('/') + 1;
      const prefix = document.createElement('span'), name = document.createElement('span');
      prefix.className = 'path-prefix'; prefix.textContent = path.slice(0, split);
      name.className = 'path-basename'; name.textContent = path.slice(split);
      this.text.replaceChildren(prefix, name); this.measure.replaceChildren(prefix.cloneNode(true), name.cloneNode(true));
      this.selectingPath = false; this.restart();
    }
    this.node.title = path;
  }
  private readonly interaction = (event: Event) => { this.paused = (event as CustomEvent<boolean>).detail; this.restart(); };
  private readonly restart = () => {
    if (this.disposed) return;
    this.reset();
    if (this.pathMode) {
      const name = this.measure.lastElementChild;
      if (name) this.node.style.setProperty('--path-basename-width', `${name.getBoundingClientRect().width}px`);
      const selection = this.node.ownerDocument.getSelection();
      if (this.selectingPath || selection && !selection.isCollapsed && this.text.contains(selection.anchorNode) && this.text.contains(selection.focusNode)) return;
    }
    if (!this.hovered || this.paused || this.reduced.matches) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const distance = this.measure.getBoundingClientRect().width - this.node.clientWidth;
      if (distance <= 0) return;
      this.node.classList.add('scrolling');
      this.animation = this.text.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${-distance}px)` }],
        { duration: distance / 30 * 1000, easing: 'linear', fill: 'forwards' });
    }, 300);
  };
  private reset(): void { clearTimeout(this.timer); this.animation?.cancel(); this.animation = undefined; this.node.classList.remove('scrolling'); }
  dispose(): void {
    this.disposed = true; cancelAnimationFrame(this.measureFrame); this.measureFrame = 0;
    this.reset(); this.observer.disconnect(); document.removeEventListener('qf-interaction', this.interaction);
    this.reduced.removeEventListener('change', this.restart); document.fonts?.removeEventListener('loadingdone', this.restart);
  }
}
