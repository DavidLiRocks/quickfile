import { LIMITS, MiB } from '../domain/limits';
import { normalizeError } from '../domain/errors';
import { appI18n, uiText } from '../i18n/app';
import type { HtmlPage } from '../native/text-client';
import { errorMessage } from './messages';
import './html-pages.css';

interface HtmlPagesOptions {
  signal: AbortSignal;
  read(index: number, revision?: string): Promise<HtmlPage>;
  preview(): void;
  reload(): void;
}

/** A read-only text surface. Never pass a partial document to the editor or the HTML renderer. */
export async function htmlPages(options: HtmlPagesOptions): Promise<HTMLElement> {
  const { signal } = options;
  signal.throwIfAborted();
  const first = await options.read(0);
  signal.throwIfAborted();
  const { revision, pageCount, sizeBytes } = first;
  const canPreview = sizeBytes <= LIMITS.htmlBytes;
  const size = sizeBytes / MiB;
  const rounded = Number(size.toFixed(2));
  const displaySize = rounded < size && (rounded === LIMITS.htmlEditBytes / MiB || rounded === LIMITS.htmlBytes / MiB)
    ? `> ${rounded}` : String(rounded);
  const root = document.createElement('section');
  root.className = 'html-pages';
  const header = document.createElement('header');
  const heading = document.createElement('strong'), hint = document.createElement('span');
  const preview = document.createElement('button');
  preview.type = 'button';
  preview.hidden = !canPreview;
  preview.addEventListener('click', () => { if (canPreview && !signal.aborted) options.preview(); });
  const description = document.createElement('div');
  description.append(heading, hint);
  header.append(description, preview);
  const source = document.createElement('pre');
  source.tabIndex = 0;
  source.dir = 'ltr';
  source.textContent = first.text;
  const pager = document.createElement('form');
  const previous = document.createElement('button'), next = document.createElement('button');
  previous.type = next.type = 'button';
  const page = document.createElement('input');
  page.type = 'number'; page.min = '1'; page.max = String(pageCount); page.value = '1'; page.required = true;
  const count = document.createElement('span');
  count.textContent = `/ ${pageCount}`;
  const go = document.createElement('button');
  go.type = 'submit';
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.hidden = true;
  reload.addEventListener('click', options.reload);
  pager.append(previous, page, count, go, next, status, reload);
  root.append(header, source, pager);

  let index = 0, busy = false;
  function labels() {
    heading.textContent = `${uiText('htmlPages.title')} · ${displaySize} MiB`;
    hint.textContent = uiText(canPreview ? 'htmlPages.warning' : 'htmlPages.sourceOnly');
    preview.textContent = uiText('htmlPages.preview');
    previous.textContent = uiText('pdf.previous');
    next.textContent = uiText('pdf.next');
    page.setAttribute('aria-label', uiText('htmlPages.page'));
    source.setAttribute('aria-label', uiText('mode.source'));
    go.textContent = uiText('common.go');
    reload.textContent = uiText('common.reload');
  }
  function controls() {
    previous.disabled = busy || index === 0;
    next.disabled = busy || index === pageCount - 1;
    page.disabled = go.disabled = busy;
    source.setAttribute('aria-busy', String(busy));
  }
  async function navigate(target: number) {
    if (busy || signal.aborted || !Number.isSafeInteger(target) || target < 0 || target >= pageCount) return;
    busy = true; controls();
    status.textContent = uiText('status.readingSource');
    reload.hidden = true;
    try {
      const result = await options.read(target, revision);
      if (signal.aborted) return;
      index = target;
      source.textContent = result.text;
      source.scrollTop = source.scrollLeft = 0;
      status.textContent = `${index + 1} / ${pageCount}`;
      source.focus({ preventScroll: true });
    } catch (cause) {
      if (signal.aborted) return;
      status.textContent = errorMessage(normalizeError(cause, 'html-page'));
      reload.hidden = false;
    } finally {
      busy = false; page.value = String(index + 1); controls();
    }
  }
  previous.addEventListener('click', () => void navigate(index - 1));
  next.addEventListener('click', () => void navigate(index + 1));
  pager.addEventListener('submit', event => { event.preventDefault(); void navigate(page.valueAsNumber - 1); });
  labels(); controls();
  signal.addEventListener('abort', appI18n.subscribe(labels), { once: true });
  return root;
}
