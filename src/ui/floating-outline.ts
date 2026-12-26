import type { OutlineTarget } from '../domain/outline';
import type { OutlineController, OutlineNode } from './outline-controller';
import { OutlineTreeView, type OutlineLabels } from './outline-tree-view';
import type { ReadingWorkspace } from './reading-workspace';
import './floating-outline.css';

const MAX_MARKS = 40;
let panelSequence = 0;

/** The rail supports a temporary list. A toolbar button only toggles a docked column. */
export class FloatingOutline {
  readonly node = document.createElement('nav');
  private readonly trigger: HTMLButtonElement;
  private readonly panel = document.createElement('div');
  private readonly list = document.createElement('div');
  private readonly pin?: HTMLButtonElement;
  private tree?: OutlineTreeView;
  private readonly unsubscribe?: () => void;
  private hoverTimer?: number;
  private nodes?: ReadonlyMap<string, OutlineNode>;
  private current = -1;
  private pinned = false;

  constructor(private readonly controller: OutlineController, private readonly options: {
    labels: OutlineLabels; navigate(target: OutlineTarget): void;
    toolbarButton?: HTMLButtonElement;
    choices?: Pick<ReadingWorkspace, 'openChoices' | 'closeChoices'>;
    configurePin?(button: HTMLButtonElement, pinned: boolean, name: string): void;
  }) {
    this.node.className = 'floating-outline';
    this.trigger = options.toolbarButton ?? document.createElement('button');
    this.trigger.type = 'button';
    this.trigger.setAttribute('aria-expanded', 'false');
    this.panel.id = `floating-outline-${++panelSequence}`;
    this.trigger.setAttribute('aria-controls', this.panel.id);
    this.panel.className = 'floating-outline-panel';
    this.panel.hidden = true;
    this.list.className = 'floating-outline-list';
    this.panel.append(this.list);
    if (options.configurePin && !options.toolbarButton) {
      this.pin = document.createElement('button');
      this.pin.type = 'button';
      this.pin.className = 'floating-outline-pin';
      // Keep a focused heading or level picker in place until the click completes.
      this.pin.onmousedown = event => {
        if (event.button === 0 && this.panel.contains(document.activeElement)) event.preventDefault();
      };
      this.panel.append(this.pin);
    }
    if (options.toolbarButton) {
      this.node.classList.add('has-toolbar-trigger');
      this.trigger.onkeydown = event => this.key(event);
    } else {
      this.bindRail();
    }
    this.node.append(this.panel);
    this.setLabels(options.labels);
    if (options.toolbarButton) return;
    this.node.onkeydown = event => this.key(event);
    this.node.addEventListener('focusout', event => {
      // WebKit blurs buttons with a null relatedTarget before delivering a tap.
      // Outside pointer presses are handled by the shell.
      if (event.relatedTarget instanceof Node && !this.contains(event.relatedTarget)) this.close();
    });
    this.unsubscribe = controller.subscribe(() => this.update());
    this.update();
    if (controller.usesLevels) return;
    // PDF and Quick Look keep their flat list and roving tab stop.
    this.list.addEventListener('focusin', event => {
      const previous = this.list.querySelector<HTMLButtonElement>('[tabindex="0"]');
      if (previous) previous.tabIndex = -1;
      (event.target as HTMLButtonElement).tabIndex = 0;
    });
    this.list.onclick = event => {
      const row = (event.target as Element).closest('button');
      const id = row?.dataset.outlineId;
      const target = id && this.controller.node(id)?.item.target;
      if (!target || !this.node.isConnected || this.panel.hidden) return;
      this.close();
      this.controller.setCurrent(id);
      this.options.navigate(target);
    };
  }

  get toolbarButton(): HTMLButtonElement | undefined { return this.options.toolbarButton; }

  contains(target: Node): boolean {
    return this.node.contains(target) || !!this.tree?.levelMenu?.contains(target);
  }

  private bindRail(): void {
    this.trigger.className = 'floating-outline-rail';
    this.node.append(this.trigger);
    // After the pin handles the click, the rail can land directly under the
    // pointer. Require a fresh hover in that case, but still allow a click.
    let waitForExit = false;
    this.node.onclick = event => {
      if (event.target === this.pin && event.detail && !this.pinned) {
        waitForExit = this.trigger.contains(document.elementFromPoint(event.clientX, event.clientY));
      }
    };
    // Wait for an actual move: hiding the panel under a stationary pointer
    // (e.g. Escape) can itself cause a pointerenter on the rail.
    this.trigger.onpointermove = event => {
      if (!waitForExit && event.pointerType === 'mouse' && !event.buttons && this.hoverTimer === undefined) {
        this.hoverTimer = window.setTimeout(() => this.open(false), 100);
      }
    };
    this.node.onpointerleave = event => {
      waitForExit = false;
      if (event.pointerType === 'mouse' && !this.tree?.levelMenu && !this.panel.contains(document.activeElement)) this.close();
    };
    this.trigger.onclick = event => this.open(event.detail === 0);
  }

  setLabels(labels: OutlineLabels, triggerLabel = this.toolbarButton ? labels.tree : labels.expand(labels.tree)): void {
    this.options.labels = labels;
    this.node.setAttribute('aria-label', labels.tree);
    if (this.toolbarButton) this.toolbarButton.title = triggerLabel;
    this.trigger.setAttribute('aria-label', triggerLabel);
    this.updatePin();
    if (this.tree) this.tree.setLabels(labels);
    else if (!this.panel.hidden) this.renderList();
  }

  setPinned(pinned: boolean): void {
    if ((!this.pin && !this.toolbarButton) || this.pinned === pinned) return;
    this.pinned = pinned;
    this.node.classList.toggle('is-pinned', pinned);
    if (!this.toolbarButton) this.trigger.hidden = pinned;
    this.updatePin();
    if (pinned) this.open(false);
    else this.close();
  }

  private updatePin(): void {
    if (!this.pin) return;
    this.options.configurePin?.(this.pin, this.pinned, this.options.labels.tree);
    this.pin.setAttribute('aria-pressed', String(this.pinned));
  }

  private renderRail(nodes: ReadonlyMap<string, OutlineNode>): void {
    const marks = document.createDocumentFragment();
    // Sample long documents into a bounded rail, but keep every title in the panel.
    const count = Math.min(nodes.size, MAX_MARKS);
    for (const { index, depth } of nodes.values()) {
      if (Math.floor(index * count / nodes.size) < marks.childElementCount) continue;
      const mark = document.createElement('span');
      if (depth === 1) mark.className = 'top-level';
      marks.append(mark);
    }
    this.trigger.replaceChildren(marks);
  }

  private update(): void {
    const nodes = this.controller.orderedNodes;
    if (nodes !== this.nodes) {
      this.nodes = nodes;
      this.renderRail(nodes);
      this.current = -1;
      if (!this.panel.hidden && !this.tree) this.renderList();
    }
    const index = this.controller.currentId ? nodes.get(this.controller.currentId)?.index ?? -1 : -1;
    if (this.current === index) return;
    this.trigger.querySelector('.current')?.classList.remove('current');
    if (index >= 0) this.trigger.children[Math.floor(index * this.trigger.childElementCount / nodes.size)].classList.add('current');
    this.current = index;
    // The rail tracks all headings; the tree highlights only visible rows.
    if (this.tree || this.panel.hidden) return;
    this.list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    this.list.children[index]?.setAttribute('aria-current', 'location');
    if (this.pinned && !this.list.matches(':hover, :focus-within')) {
      const row = this.list.children[index] as HTMLElement | undefined;
      if (row && (row.offsetTop < this.list.scrollTop || row.offsetTop + row.offsetHeight > this.list.scrollTop + this.list.clientHeight)) {
        this.list.scrollTop = row.offsetTop - (this.list.clientHeight - row.offsetHeight) / 2;
      }
    }
  }

  private renderList(): void {
    const labels = this.options.labels;
    const nodes = this.controller.orderedNodes;
    for (const [id, { item, depth, index }] of nodes) {
      let row = this.list.children[index] as HTMLButtonElement | undefined;
      if (row?.dataset.outlineId !== id) {
        row = document.createElement('button');
        row.className = 'outline-item';
        row.type = 'button';
        row.dataset.outlineId = id;
        this.list.insertBefore(row, this.list.children[index] ?? null);
      }
      const label = item.label || labels.untitled || '…';
      row.textContent = label;
      row.title = item.target ? label : labels.unavailable(label);
      row.disabled = !item.target;
      row.tabIndex = -1;
      row.style.setProperty('--outline-depth', String(Math.min(depth, 8)));
      if (id === this.controller.currentId) row.setAttribute('aria-current', 'location');
      else row.removeAttribute('aria-current');
    }
    while (this.list.childElementCount > nodes.size) this.list.lastElementChild!.remove();
    const entry = this.list.querySelector<HTMLButtonElement>('button:focus')
      ?? this.list.querySelector<HTMLButtonElement>('button[aria-current]:enabled')
      ?? this.list.querySelector<HTMLButtonElement>('button:enabled');
    if (entry) entry.tabIndex = 0;
  }

  private open(focus: boolean): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    if (this.node.hidden || !this.node.isConnected) return;
    if (this.panel.hidden) {
      this.panel.hidden = false;
      this.trigger.setAttribute('aria-expanded', 'true');
      if (this.controller.usesLevels) {
        this.controller.prepareOverview();
        this.tree = new OutlineTreeView(this.list, this.controller, {
          ...this.options,
          navigate: target => { this.close(); this.options.navigate(target); },
        });
      } else {
        this.renderList();
        const current = this.list.children[this.current] as HTMLElement | undefined;
        this.list.scrollTop = current ? current.offsetTop - (this.list.clientHeight - current.offsetHeight) / 2 : 0;
      }
    }
    if (focus) (this.list.querySelector<HTMLButtonElement>('[tabindex="0"]') ?? this.pin)?.focus();
  }

  private key(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target === this.trigger && event.key === 'ArrowDown') {
      event.preventDefault();
      if (this.toolbarButton && !this.pinned) this.toolbarButton.click();
      if (!this.toolbarButton || this.pinned) this.open(true);
      return;
    }
    if (this.tree || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || this.panel.hidden) return;
    event.preventDefault();
    const rows = [...this.list.querySelectorAll<HTMLButtonElement>('button:enabled')];
    const index = rows.indexOf(event.target as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : index + (event.key === 'ArrowDown' ? 1 : -1);
    rows[Math.max(0, Math.min(next, rows.length - 1))]?.focus();
  }

  close(restoreFocus = false): boolean {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    if (this.pinned || this.panel.hidden) return false;
    if (restoreFocus || this.panel.contains(document.activeElement)) this.trigger.focus({ preventScroll: true });
    this.panel.hidden = true;
    this.trigger.setAttribute('aria-expanded', 'false');
    this.tree?.dispose();
    this.tree = undefined;
    this.list.replaceChildren();
    return true;
  }

  dispose(): void {
    clearTimeout(this.hoverTimer);
    this.tree?.dispose();
    this.unsubscribe?.();
    this.toolbarButton?.remove();
    this.node.remove();
  }
}
