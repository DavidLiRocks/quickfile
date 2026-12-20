import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { UpdatePresentation } from './app-update';
import { appTheme } from '../settings/environment';
import icon from '../../src-tauri/icons/128x128.png';
import './app-update.css';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

// Release notes are untrusted. Only headings and bullet structure are
// recognized. No HTML, links, remote images or Markdown execution.
function renderNotes(target: HTMLElement, version: string, date: string, notes: string): void {
  target.replaceChildren(element('h3', '', 'QuickFile ' + version));
  if (date) target.append(element('time', '', date));
  let list: HTMLUListElement | undefined;
  for (const raw of notes.split('\n')) {
    const line = raw.trim();
    if (!line || line.replace(/^#+\s*/, '') === 'QuickFile ' + version) continue;
    if (/^[-*•]\s/.test(line)) {
      if (!list) { list = element('ul'); target.append(list); }
      list.append(element('li', '', line.slice(2)));
    } else {
      list = undefined;
      const heading = /^#{1,4}\s+(.+)/.exec(line);
      target.append(heading ? element('h4', '', heading[1]) : element('p', '', line));
    }
  }
  target.scrollTop = 0;
}

export async function mountUpdateWindow(root: HTMLElement): Promise<void> {
  const panel = element('main', 'qf-app-update');
  const titleBar = element('header', 'update-titlebar');
  titleBar.setAttribute('data-tauri-drag-region', '');
  titleBar.addEventListener('contextmenu', event => event.preventDefault());
  const image = element('img');
  image.src = icon;
  image.alt = '';
  const heading = element('h2');
  const current = element('span', 'qf-app-update-current-version');
  const status = element('span');
  status.setAttribute('role', 'status');
  const notice = element('p', 'qf-app-update-notice');
  const notes = element('section', 'qf-app-update-notes');
  const rail = element('div', 'rail');
  const fill = element('div');
  rail.setAttribute('role', 'progressbar');
  rail.append(fill);
  const size = element('span', 'size');
  const future = element('label', 'future');
  const check = element('input');
  check.type = 'checkbox';
  const label = element('span');
  future.append(check, label);
  const buttons = element('div', 'actions');
  const summary = element('div', 'summary');
  summary.append(current, status);
  panel.append(image, heading, summary, rail, size, notice, notes, future, buttons);
  root.replaceChildren(titleBar, panel);

  let view: UpdatePresentation | undefined;
  let lastLayout = '';
  let lastButtons = '';
  let lastNotes = '';
  function send(action: string): void {
    if (view && !view.content.busy) void invoke('update_window_action', { id: view.id, action });
  }
  check.addEventListener('change', () => {
    check.checked = !!view?.content.future?.checked;
    send('toggle');
  });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !view?.compact) send('close');
  });

  function receive(next: UpdatePresentation | null): void {
    if (!next || (view && next.sequence <= view.sequence)) return;
    view = next;
    const { content, compact } = next;
    const html = document.documentElement;
    appTheme.setPreference(next.dark ? 'dark' : 'light');
    html.dir = content.direction;
    html.lang = content.locale;
    panel.classList.toggle('compact', compact);
    titleBar.textContent = next.title;
    titleBar.classList.toggle('compact', compact);
    heading.textContent = content.heading;
    current.hidden = compact;
    current.textContent = content.current;
    summary.hidden = compact && !content.status;
    status.textContent = content.status;
    notice.hidden = !content.notice;
    notice.textContent = content.notice;
    notes.hidden = !content.notes;
    const noteKey = JSON.stringify([content.version, content.date, content.notes]);
    if (lastNotes !== noteKey) {
      lastNotes = noteKey;
      renderNotes(notes, content.version, content.date, content.notes);
    }
    rail.hidden = !compact || !content.buttons.some(button => button.action === 'cancel' || button.action === 'restart');
    rail.setAttribute('aria-label', content.heading);
    rail.classList.toggle('indeterminate', content.progress === null);
    if (content.progress === null) rail.removeAttribute('aria-valuenow');
    else rail.setAttribute('aria-valuenow', String(Math.round(content.progress * 100)));
    fill.style.width = (content.progress ?? 0.36) * 100 + '%';
    size.textContent = content.size;
    size.hidden = !content.size;
    future.hidden = !content.future;
    check.checked = !!content.future?.checked;
    check.disabled = content.busy;
    label.textContent = content.future?.label ?? '';
    const signature = JSON.stringify(content.buttons);
    if (signature !== lastButtons) {
      lastButtons = signature;
      buttons.replaceChildren(...content.buttons.map(({action, label, primary}) => {
        const button = element('button', primary ? 'primary' : '', label);
        button.type = 'button';
        button.dataset.action = action;
        button.onclick = () => send(action);
        return button;
      }));
    }
    for (const button of buttons.querySelectorAll('button')) button.disabled = content.busy;
    const height = Math.ceil(panel.getBoundingClientRect().bottom);
    const layout = JSON.stringify([next.id, compact, next.title, height]);
    if (lastLayout !== layout) {
      lastLayout = layout;
      void invoke('layout_update_window', { id: next.id, height }).catch(cause => {
        lastLayout = '';
        console.error('QuickFile update layout', cause);
      });
    }
  }
  await listen<UpdatePresentation>('quickfile:update-window', event => receive(event.payload));
  receive(await invoke<UpdatePresentation | null>('read_update_window'));
}
