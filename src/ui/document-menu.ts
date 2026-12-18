import { uiText } from '../i18n/app';
import type { DocumentEntry } from '../domain/document';
import type { ReadingOrder } from '../app/document-store';
import type { MoveTarget } from './sidebar-drag';
import { icon } from './icons';

async function copyPath(path: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(path);

  // Some desktop WebViews don't expose the async clipboard. Supply plain
  // text to the copy event without selecting or changing the editor contents.
  const copy = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', path);
    event.preventDefault();
  };
  document.addEventListener('copy', copy, { once: true });
  try {
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    document.removeEventListener('copy', copy);
  }
}

export class DocumentMenu {
  readonly node = document.createElement('div');
  private trigger?: HTMLElement;
  id?: string;
  private titleEntry?: DocumentEntry;

  constructor(root: HTMLElement, private readonly actions: {
    focus(id: string): void;
    fallback(): void;
    move(target: MoveTarget): void;
    pin(id: string): void;
    remove(id: string): void;
    copyFailed(): void;
  }) {
    this.node.className = 'document-menu';
    this.node.setAttribute('role', 'menu');
    this.node.hidden = true;
    root.append(this.node);
  }

  openTitle(entry: DocumentEntry, trigger: HTMLElement, x: number, y: number, revealLabel: string, reveal?: () => void): void {
    const path = entry.displayPath;
    const copy = this.item(uiText('toolbar.copyFilePath'), () => {
      this.close();
      void copyPath(path).catch(this.actions.copyFailed);
    }, !path || path.startsWith('…'));
    copy.prepend(icon('copy'));
    const show = this.item(revealLabel, () => { this.close(); reveal?.(); }, !reveal);
    show.prepend(icon('reveal'));
    this.titleEntry = entry;
    this.show(entry.id, trigger, x, y, [copy, show]);
  }

  syncTitle(active: DocumentEntry | undefined): void {
    const target = this.titleEntry;
    if (target && (target.id !== active?.id || target.displayPath !== active.displayPath || target.registrationId !== active.registrationId)) {
      this.close(false);
    }
  }

  openSidebar(entry: DocumentEntry, order: ReadingOrder, filtered: boolean, trigger: HTMLElement, x: number, y: number, initialOffset = 0): void {
    const { id, group } = entry;
    const ids = group === 'pinned' ? order.pinnedIds : order.readingIds;
    const index = ids.indexOf(id);
    const move = (beforeId: string | null) => { this.close(); this.actions.move({ documentId: id, targetGroup: group, beforeId }); this.actions.focus(id); };
    const moves = [
      this.item(uiText('sidebar.moveUp'), () => move(ids[index - 1]), filtered || index <= 0),
      this.item(uiText('sidebar.moveDown'), () => move(ids[index + 2] ?? null), filtered || index >= ids.length - 1),
      this.item(uiText(group === 'reading' ? 'sidebar.movePinned' : 'sidebar.moveReading'), () => { this.close(); this.actions.pin(id); this.actions.focus(id); }),
    ];
    const remove = this.item(uiText('common.remove'), () => { this.close(); this.actions.remove(id); });
    this.titleEntry = undefined;
    this.show(id, trigger, x, y, [...moves, document.createElement('hr'), remove], initialOffset);
  }

  private show(id: string, trigger: HTMLElement, x: number, y: number, items: HTMLElement[], initialOffset = 0): void {
    this.id = id;
    this.trigger = trigger;
    this.node.classList.toggle('title-menu', !!this.titleEntry);
    this.node.replaceChildren(...items);
    this.node.hidden = false;
    this.node.style.left = `${Math.max(4, Math.min(x, window.innerWidth - this.node.offsetWidth - 4))}px`;
    this.node.style.top = `${Math.max(4, Math.min(y, window.innerHeight - this.node.offsetHeight - 4))}px`;
    const enabled = items.filter(control => control instanceof HTMLButtonElement && !control.disabled);
    const focus = (index: number) => enabled[(index % enabled.length + enabled.length) % enabled.length]?.focus();
    this.node.onkeydown = event => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
        focus(event.key === 'Home' ? 0 : event.key === 'End' ? -1 : index + (event.key === 'ArrowDown' ? 1 : -1));
      } else if (event.key === 'Tab') this.close();
    };
    focus(initialOffset);
  }

  close(restore = true): boolean {
    if (this.node.hidden) return false;
    this.node.hidden = true;
    this.id = undefined;
    this.titleEntry = undefined;
    if (restore) {
      if (this.trigger?.isConnected) this.trigger.focus({ preventScroll: true });
      else this.actions.fallback();
    }
    this.trigger = undefined;
    return true;
  }

  private item(label: string, action: () => void, disabled = false): HTMLButtonElement {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.disabled = disabled;
    node.setAttribute('role', 'menuitem');
    node.addEventListener('click', action);
    return node;
  }
}
