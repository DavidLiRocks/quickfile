import { uiText } from '../i18n/app';
import type { DocumentEntry } from '../domain/document';
import type { ReadingOrder } from '../app/document-store';
import type { MoveTarget } from './sidebar-drag';

export class SidebarMenu {
  readonly node = document.createElement('div');
  private trigger?: HTMLElement;
  id?: string;

  constructor(root: HTMLElement, private readonly actions: {
    focus(id: string): void;
    fallback(): void;
    move(target: MoveTarget): void;
    pin(id: string): void;
    remove(id: string): void;
  }) {
    this.node.className = 'document-menu';
    this.node.setAttribute('role', 'menu');
    this.node.hidden = true;
    root.append(this.node);
  }

  open(entry: DocumentEntry, order: ReadingOrder, filtered: boolean, trigger: HTMLElement, x: number, y: number, initialOffset = 0): void {
    const { id, group } = entry;
    this.id = id;
    this.trigger = trigger;
    const ids = group === 'pinned' ? order.pinnedIds : order.readingIds;
    const index = ids.indexOf(id);
    const move = (beforeId: string | null) => { this.close(); this.actions.move({ documentId: id, targetGroup: group, beforeId }); this.actions.focus(id); };
    const moves = [
      this.item(uiText('sidebar.moveUp'), () => move(ids[index - 1]), filtered || index <= 0),
      this.item(uiText('sidebar.moveDown'), () => move(ids[index + 2] ?? null), filtered || index >= ids.length - 1),
      this.item(uiText(group === 'reading' ? 'sidebar.movePinned' : 'sidebar.moveReading'), () => { this.close(); this.actions.pin(id); this.actions.focus(id); }),
    ];
    const remove = this.item(uiText('common.remove'), () => { this.close(); this.actions.remove(id); });
    this.node.replaceChildren(...moves, document.createElement('hr'), remove);
    this.node.hidden = false;
    this.node.style.left = `${Math.max(4, Math.min(x, window.innerWidth - this.node.offsetWidth - 4))}px`;
    this.node.style.top = `${Math.max(4, Math.min(y, window.innerHeight - this.node.offsetHeight - 4))}px`;
    const enabled = [...moves, remove].filter(control => !control.disabled);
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
