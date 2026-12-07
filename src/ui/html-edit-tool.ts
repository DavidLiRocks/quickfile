import type { EditorHost } from '../editor/host';
import { uiText } from '../i18n/app';

export type HtmlEditTool = 'tag' | 'link' | 'image';

export function htmlEditForm(type: HtmlEditTool, editor: EditorHost, blocked: () => boolean, finish: () => void): HTMLFormElement {
  const form = document.createElement('form'), input = document.createElement('input');
  input.type = 'text'; input.required = true;
  input.value = type === 'tag' ? 'div' : '';
  input.setAttribute('aria-label', uiText(type === 'tag' ? 'html.tagName' : type === 'link' ? 'html.linkAddress' : 'html.imageAddress'));
  input.placeholder = type === 'tag' ? 'div' : uiText('html.relativeAddress');
  const extra = document.createElement('input'); extra.type = 'text';
  extra.setAttribute('aria-label', uiText(type === 'image' ? 'html.altText' : 'html.linkText'));
  extra.placeholder = uiText(type === 'image' ? 'html.altText' : 'html.linkSelection');
  const submit = document.createElement('button');
  submit.type = 'submit'; submit.textContent = uiText('common.insert');
  form.append(input);
  if (type !== 'tag') form.append(extra);
  form.append(submit);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (blocked()) return;
    if (type === 'tag') {
      if (!editor.execute({ type: 'html-tag', tag: input.value.trim() }).accepted) return;
    } else {
      const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const { state } = editor.view;
      const selected = state.sliceDoc(state.selection.main.from, state.selection.main.to);
      const text = type === 'image' ? `<img src="${escape(input.value)}" alt="${escape(extra.value)}">`
        : `<a href="${escape(input.value)}">${extra.value ? escape(extra.value) : selected || uiText('html.linkText')}</a>`;
      editor.execute({ type: 'insert', text });
    }
    finish();
  });
  return form;
}
