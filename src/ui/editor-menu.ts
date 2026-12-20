import { indentLess, indentMore } from '@codemirror/commands';
import { language } from '@codemirror/language';
import { StateEffect } from '@codemirror/state';
import { invoke } from '@tauri-apps/api/core';
import { CommandGate, type CommandIntent } from '../app/command-router';
import { isNative } from '../native/client';
import type { BufferStore } from '../editor/buffers';
import type { EditorHost } from '../editor/host';
import { markdownCommand } from '../editor/commands';
import { markdownLanguage, markdownStatus, markdownTree, type MarkdownAction } from '../editor/markdown-tools';
import definition from '../editor/menu.json';
import { imageChooser, markdownForm, type MarkdownForm } from './markdown-form';
import { uiText } from '../i18n/app';
import type { MessageKey } from '../i18n/catalogs';
import type { IconName } from './icons';

export type EditorAction = MarkdownAction | MarkdownForm | 'html-tag' | 'indent' | 'outdent' | 'format-source';
const items: { id: string; key?: string; macKey?: string }[] = [...definition.insert, ...definition.format].flat();
const actions = items.map(item => item.id as EditorAction);
const mac = navigator.platform.startsWith('Mac');
const shortcuts = new Map<string, EditorAction>();
for (const item of items) {
  const key = mac ? item.macKey ?? item.key : item.key;
  if (key) shortcuts.set(key, item.id as EditorAction);
}
const formatShortcut = items.find(item => item.id === 'format-source')?.key;
const special: Record<string, string> = { BracketLeft: '[', BracketRight: ']', Backslash: '\\', Period: '.' };
const allText = ['indent', 'outdent'];
const disabled = { enabled: [] as string[], checked: [] as string[] };
const choiceIcons: Partial<Record<EditorAction, IconName>> = {
  'bullet-list': 'outline',
  'ordered-list': 'ordered-list',
  'task-list': 'task-list',
  link: 'link',
  image: 'image',
  'html-tag': 'source',
  table: 'type-table',
  rule: 'rule',
  'code-block': 'code-block',
  mermaid: 'diagram',
  'inline-math': 'inline-math',
  'math-block': 'math-block',
};

interface MenuOptions {
  editor: EditorHost;
  buffers: BufferStore;
  available(toolbar: boolean): boolean;
  formatButton: HTMLButtonElement;
  formatting(): boolean;
  updateStyles?(snapshot: typeof disabled): void;
  format(): void;
  owner(): string | undefined;
  popup(label: string, trigger: HTMLElement | undefined, render: (node: HTMLElement, finish: () => void) => void | Promise<void>): void;
  stale(): void;
}

/** The same selection snapshot drives menu validation, marks and toolbar actions. */
export class EditorMenu {
  private gate = new CommandGate();
  private queued = false;
  private disposed = false;
  private last = '';
  private readonly native = isNative();
  constructor(private readonly options: MenuOptions) {
    document.addEventListener('focusin', this.refresh);
    document.addEventListener('focusout', this.refresh);
    window.addEventListener('focus', this.refresh);
    window.addEventListener('blur', this.refresh);
    this.refresh();
  }
  dispose() {
    this.disposed = true;
    document.removeEventListener('focusin', this.refresh);
    document.removeEventListener('focusout', this.refresh);
    window.removeEventListener('focus', this.refresh);
    window.removeEventListener('blur', this.refresh);
    this.publish(disabled);
  }
  private publish(snapshot: typeof disabled) {
    if (!this.native) return;
    const key = JSON.stringify(snapshot);
    if (this.last === key) return;
    this.last = key;
    void invoke('sync_editor_menu', snapshot).catch(() => { this.last = ''; });
  }
  readonly refresh = () => {
    if (this.queued || this.disposed) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.disposed) return;
      const { editor, buffers } = this.options, id = editor.documentId;
      if (id && buffers.has(id) && !buffers.isComposing(id) && buffers.get(id).kind === 'markdown' &&
          !editor.view.state.facet(language)) {
        editor.view.dispatch({ effects: StateEffect.appendConfig.of(markdownLanguage) });
      }
      const snapshot = this.snapshot();
      if (id && buffers.has(id) && buffers.get(id).kind === 'markdown') {
        this.options.updateStyles?.(snapshot === disabled ? this.snapshot(true) : snapshot);
      }
      const button = this.options.formatButton;
      if (formatShortcut && snapshot.enabled.includes('format-source')) {
        const hint = mac ? formatShortcut.replace('Alt+', '⌥').replace('Shift+', '⇧') : formatShortcut;
        button.setAttribute('aria-keyshortcuts', formatShortcut);
        button.title = `${button.dataset.label} (${hint})`;
      } else {
        button.removeAttribute('aria-keyshortcuts');
        if (!button.disabled) button.title = button.dataset.label!;
      }
      this.publish(snapshot);
    });
  };
  snapshot(toolbar = false) {
    const { editor, buffers } = this.options, id = editor.documentId;
    if (this.disposed || !id || !buffers.has(id) || !this.options.available(toolbar) ||
        buffers.mutationsFrozen || buffers.isReplacing(id) || document.querySelector('dialog[open]')) return disabled;
    const { kind, state, language } = buffers.get(id);
    if (kind !== 'markdown') {
      const enabled = [...allText];
      if (kind === 'html') enabled.push('html-tag', 'link', 'image');
      if ((kind === 'html' || kind === 'code' && language) && !this.options.formatting()) enabled.push('format-source');
      return { enabled, checked: [] };
    }
    const tree = markdownTree(state);
    if (!tree) return { enabled: allText, checked: [] };
    const { checked, hasTask, code } = markdownStatus(state, tree);
    const enabled = actions.filter(id => id !== 'html-tag' && id !== 'format-source' && (id !== 'task-status' || hasTask)
      && (!code || allText.includes(id) || id === 'clear' || id === 'code-block'));
    return { enabled, checked };
  }
  choices(group: 'heading' | 'lists' | 'insert') {
    const html = this.options.buffers.get(this.options.editor.documentId!).kind === 'html';
    const { enabled, checked } = this.snapshot(true);
    const entries = group === 'insert' ? definition.insert.flat().filter(({ id }) =>
      html ? ['link', 'image', 'html-tag'].includes(id) : id !== 'html-tag')
      : definition.format.flat().filter(({ id }) => group === 'heading'
        ? id === 'body' || id.startsWith('heading-') : id.endsWith('-list'));
    return entries.map(({ id, label }) => ({
      action: id as EditorAction, icon: choiceIcons[id as EditorAction],
      disabled: !enabled.includes(id), checked: checked.includes(id),
      label: id.startsWith('heading-') ? uiText('menu.heading', { level: Number(id.slice(8)) })
        : html && id === 'link' ? uiText('html.insertLink') : html && id === 'image' ? uiText('html.insertImage') : uiText(label as MessageKey),
    }));
  }
  keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const primary = mac ? event.metaKey : event.ctrlKey;
    if ((mac ? event.ctrlKey : event.metaKey) || (!primary && !event.altKey)) return;
    // Option can produce a different character on macOS. Match the physical letter in that case.
    const useCode = /^Digit[0-9]$/.test(event.code) || event.altKey && /^Key[A-Z]$/.test(event.code);
    const key = special[event.code] ?? (useCode ? event.code.slice(-1) : event.key.toUpperCase());
    const command = shortcuts.get(`${primary ? 'CmdOrCtrl+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Shift+' : ''}${key}`);
    // The native item is disabled during formatting. A held Option shortcut
    // must not fall through as text and invalidate the pending source edit.
    if (command === 'format-source' && this.options.formatting() && this.options.available(false)) {
      event.preventDefault(); event.stopPropagation(); return;
    }
    if (!command || !this.snapshot().enabled.includes(command)) return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat && this.gate.accept({ command, operationId: crypto.randomUUID() }, 'keyboard')) this.run(command);
  }
  nativeCommand(intent: CommandIntent) {
    const action = actions.find(id => id === intent.command);
    if (!action) return;
    // Resync even if a native checkbox was auto-toggled for a no-op or echo.
    this.last = '';
    if (this.gate.accept(intent, 'native')) this.run(action);
    this.refresh();
  }
  private form(type: MarkdownForm | 'tag', trigger?: HTMLElement) {
    const { editor, buffers } = this.options;
    const { doc, selection } = editor.view.state, owner = this.options.owner(), id = editor.documentId;
    const html = buffers.get(id!).kind === 'html';
    const title = html ? type === 'tag' ? 'html.wrapTag' : type === 'link' ? 'html.insertLink' : 'html.insertImage'
      : type === 'table' ? 'menu.table' : type === 'link' ? 'menu.link' : 'menu.image';
    this.options.popup(uiText(title), trigger, (node, finish) => {
      const current = () => {
        if (node.hidden || !this.options.available(true)) return false;
        const state = editor.view.state;
        if (editor.documentId === id && this.options.owner() === owner && doc === state.doc && state.selection.eq(selection)) return true;
        finish(); this.options.stale(); return false;
      };
      const done = () => { finish(); editor.view.focus(); };
      if (html && type !== 'table') {
        const slot = node.appendChild(document.createElement('div'));
        return import('./html-edit-tool').then(({ htmlEditForm }) => {
          if (!node.contains(slot) || !current()) return;
          const form = htmlEditForm(type, editor, () => !current(), done);
          if (type === 'image') imageChooser(form, form.querySelector('input')!, id!, owner);
          slot.replaceWith(form);
        });
      }
      if (type !== 'tag') node.append(markdownForm(type, editor, owner, current, done));
    });
  }
  run(action: EditorAction, trigger?: HTMLElement) {
    if (!this.snapshot(!!trigger).enabled.includes(action)) return;
    const { editor } = this.options;
    if (action === 'format-source') return this.options.format();
    if (action === 'html-tag') return this.form('tag', trigger);
    if (action === 'link' || action === 'image' || action === 'table') {
      return this.form(action, trigger);
    }
    if (action === 'indent') indentMore(editor.view);
    else if (action === 'outdent') indentLess(editor.view);
    else editor.execute(markdownCommand(action));
    if (!trigger || !allText.includes(action)) editor.view.focus();
  }
}
