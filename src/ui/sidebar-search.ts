import { ReadingListSearch, type ListSearchRun, type ListSearchView } from '../app/reading-list-search';
import type { DocumentAction, DocumentState, ReadingOrder } from '../app/document-store';
import { uiText } from '../i18n/app';
import { setButtonIcon } from './icons';
import type { SidebarListModel } from './sidebar-list-model';
export { SidebarMenu } from './sidebar-menu';

interface ScrollAnchor { id: string | null; top: number; delta: number }
interface Options {
  input: HTMLInputElement;
  list: HTMLElement;
  model: SidebarListModel;
  load?: () => Promise<ListSearchRun>;
  state(): DocumentState;
  enter(): void;
  render(scroll?: number): void;
  focus(id: string): void;
}

export class SidebarSearch {
  view: ListSearchView | null = null;
  readonly query?: ReadingListSearch;
  private readonly clear = document.createElement('button');
  private readonly feedback = document.createElement('div');
  private composing = false;
  private anchor?: ScrollAnchor;
  private restore?: ScrollAnchor;
  private projection?: { order: ReadingOrder; matched: ReadonlySet<string>; result: ReadingOrder };

  constructor(private readonly options: Options) {
    if (options.load) {
      const load = options.load;
      let run: ListSearchRun | undefined;
      this.query = new ReadingListSearch(async (...args) => {
        run ??= await load();
        args[2].throwIfAborted();
        return run(...args);
      }, options.state, view => this.setView(view));
    }
    this.clear.type = 'button';
    this.clear.className = 'icon-button list-search-clear';
    this.clear.hidden = true;
    this.clear.addEventListener('click', () => this.clearInput());
    this.feedback.className = 'list-search-status';
    this.feedback.setAttribute('role', 'status');
    this.feedback.hidden = true;
    options.input.after(this.clear, this.feedback);
    for (const type of ['compositionstart', 'compositionend', 'input']) {
      options.input.addEventListener(type, event => this.inputEvent(event));
    }
    options.input.addEventListener('keydown', event => {
      if (this.composing || event.isComposing || event.keyCode === 229) { event.stopImmediatePropagation(); return; }
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && options.input.value) {
        event.preventDefault(); event.stopPropagation(); this.clearInput();
      } else if (event.key === 'ArrowDown' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && this.view) {
        event.preventDefault(); this.focusResult(null, 1);
      }
    });
    this.labels();
  }

  inputEvent(event: Event): void {
    if (this.options.input.disabled) return;
    if (event.type === 'compositionstart') this.composing = true;
    if (event.type === 'compositionend') this.composing = false;
    if (!this.composing && (event.type === 'compositionend' || event.type === 'input' && !(event as InputEvent).isComposing)) this.submit();
  }

  private submit(): void {
    const { input, model, list } = this.options;
    this.clear.hidden = !input.value;
    this.query?.setInput(input.value, model.visible(list.scrollTop, list.clientHeight, 0).map(row => row.id));
  }

  membershipChanged(action: DocumentAction['type']): void {
    if (['REGISTER_BATCH', 'CLOSE', 'RESELECT_MERGE', 'PREVIEW_RECEIVED'].includes(action)) this.query?.membershipChanged();
  }

  private clearInput(): void {
    this.options.input.value = '';
    this.options.input.focus({ preventScroll: true });
    this.submit();
  }

  labels(): void {
    setButtonIcon(this.clear, 'remove', uiText('sidebar.searchClear'));
    this.status();
  }

  private setView(view: ListSearchView | null): void {
    const { list, model, enter, render } = this.options;
    const entering = !!view && !this.view;
    if (entering) {
      enter();
      const top = list.scrollTop;
      const id = model.visible(top, list.clientHeight, 0)[0]?.id ?? null;
      this.anchor = { id, top, delta: id ? top - (model.offset(id) ?? top) : 0 };
    } else if (!view) {
      this.restore = this.anchor;
      this.anchor = undefined;
    }
    this.view = view;
    this.projection = undefined;
    this.status();
    render(entering ? 0 : undefined);
  }

  order(order: ReadingOrder): ReadingOrder {
    const matched = this.view?.matched;
    if (!matched) return order;
    if (this.projection?.order !== order || this.projection.matched !== matched) {
      this.projection = { order, matched, result: {
        pinnedIds: order.pinnedIds.filter(id => matched.has(id)),
        readingIds: order.readingIds.filter(id => matched.has(id)),
      } };
    }
    return this.projection.result;
  }

  focusResult(id: string | null, step: -1 | 1): void {
    const groups = this.options.model.groups;
    for (const [groupIndex, { ids }] of groups.entries()) {
      const index = id ? ids.indexOf(id) : -1;
      if (index < 0) continue;
      const neighbor = groups[groupIndex + step]?.ids;
      const next = ids[index + step] ?? (step > 0 ? neighbor?.[0] : neighbor?.at(-1));
      if (next) this.options.focus(next);
      else if (step < 0) this.options.input.focus({ preventScroll: true });
      return;
    }
    const next = step > 0
      ? groups.find(group => group.ids.length)?.ids[0]
      : [...groups].reverse().find(group => group.ids.length)?.ids.at(-1);
    if (next) this.options.focus(next);
  }

  restoreScroll(): void {
    if (!this.restore) return;
    const { id, top, delta } = this.restore;
    const offset = id ? this.options.model.offset(id) : null;
    this.options.list.scrollTop = offset === null ? top : offset + delta;
    this.restore = undefined;
  }

  private status(): void {
    const status = this.feedback;
    const view = this.view;
    status.hidden = !view;
    const text = !view ? '' : view.searching ? uiText('search.searching')
      : view.incomplete ? uiText('sidebar.searchPartial', { count: view.matched.size, incomplete: view.incomplete })
      : view.matched.size ? uiText('sidebar.searchCount', { count: view.matched.size })
      : uiText('search.none');
    if (status.textContent !== text) status.textContent = text;
  }
}
