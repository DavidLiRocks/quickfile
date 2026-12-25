import { invoke } from '@tauri-apps/api/core';
import { isNative } from '../native/client';
import { uiText } from '../i18n/app';
import { markdownCommand } from '../editor/commands';
import type { EditorHost } from '../editor/host';

export type MarkdownForm = 'link' | 'image' | 'table';

export function imageChooser(form: HTMLFormElement, input: HTMLInputElement, documentId: string, registrationId?: string) {
  if (!isNative() || !registrationId) return;
  const choose = document.createElement('button');
  choose.type = 'button'; choose.textContent = uiText('menu.browse');
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    try {
      const path = await invoke<string | null>('pick_editor_image', { documentId, registrationId });
      if (path) {
        input.value = path.split('/').map(encodeURIComponent).join('/');
        input.setCustomValidity('');
      }
    } catch (error) {
      input.setCustomValidity(error === 'RESOURCE_OUTSIDE_ROOT' ? uiText('menu.imageRoot') : uiText('common.failed'));
      if (form.isConnected && !form.closest('[hidden]')) input.reportValidity();
    } finally {
      choose.disabled = false;
    }
  });
  input.addEventListener('input', () => input.setCustomValidity(''));
  if (input.parentElement instanceof HTMLLabelElement) input.parentElement.after(choose);
  else input.after(choose);
}

export function markdownForm(type: MarkdownForm, editor: EditorHost, registrationId: string | undefined, current: () => boolean, finish: () => void) {
  const form = document.createElement('form');
  form.className = 'rw-insert-form';
  const field = (name: string, max?: number) => {
    const label = document.createElement('label'), input = document.createElement('input');
    label.textContent = name;
    if (max) {
      input.type = 'number'; input.min = '1'; input.max = String(max); input.value = '3'; input.required = true;
    } else input.type = 'text';
    label.append(input); form.append(label);
    return input;
  };
  const table = type === 'table', image = type === 'image';
  const first = table ? field(uiText('menu.rows'), 100) : field(uiText(image ? 'html.imageAddress' : 'html.linkAddress'));
  const second = table ? field(uiText('menu.columns'), 32) : field(uiText(image ? 'html.altText' : 'html.linkText'));
  if (!table) {
    first.required = true; first.placeholder = uiText('html.relativeAddress');
    first.pattern = '.*\\S.*';
    const { state } = editor.view, { main, ranges } = state.selection;
    if (ranges.length === 1) second.value = state.sliceDoc(main.from, main.to);
    if (image) imageChooser(form, first, editor.documentId!, registrationId);
  }
  const submit = document.createElement('button');
  submit.type = 'submit'; submit.textContent = uiText('common.insert'); form.append(submit);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!current()) return;
    const command = markdownCommand(type === 'table'
      ? { action: type, rows: first.valueAsNumber, columns: second.valueAsNumber }
      : { action: type, address: first.value.trim(), label: second.value });
    if (editor.execute(command).accepted) finish();
  });
  return form;
}
