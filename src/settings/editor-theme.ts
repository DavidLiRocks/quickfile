import { Compartment, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { EffectiveTheme } from './theme';
import './theme.css';

// CodeMirror keeps mounted style modules for the lifetime of their document.
const editorThemes = new Map<EffectiveTheme, Extension>();
export function editorTheme(theme: EffectiveTheme): Extension {
  const cached = editorThemes.get(theme);
  if (cached) return cached;
  const dark = theme === 'dark';
  const backgroundColor = 'var(--reader-bg)';
  const color = 'var(--reader-fg)';
  const extension = [EditorView.editorAttributes.of({ 'data-theme': theme }), EditorView.theme({
    '&': {
      backgroundColor, color, direction: 'ltr',
      height: '100%', minHeight: '0', minWidth: '0', boxSizing: 'border-box', overflow: 'hidden',
      '--qf-editor-inset': '20px', paddingInline: 'var(--qf-editor-inset)',
    },
    '@container (max-width: 480px)': { '&': { '--qf-editor-inset': '16px' } },
    // Resolve line height here so the smaller line numbers inherit the same spacing.
    '.cm-scroller': { overflow: 'auto', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '13px', lineHeight: '1.6em' },
    '.cm-content': { caretColor: color },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: color },
    // The sticky gutter must cover code scrolling behind it.
    '.cm-gutters': { backgroundColor, color: 'var(--muted)', border: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { fontSize: 'calc(1em - 1px)', minWidth: '36px', padding: '0 10px 0 0', textAlign: 'right' },
    // Match CodeMirror's focused selection selector so its default cannot win.
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'color-mix(in srgb, var(--accent) 23%, transparent)',
    },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--hover)' },
    '.cm-matchingBracket': { outline: '1px solid var(--accent)' },
  }, { dark }), syntaxHighlighting(HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword], color: dark ? '#dcb3f4' : '#754097' },
    { tag: [tags.string, tags.special(tags.string)], color: dark ? '#b8d99e' : '#376321' },
    { tag: [tags.number, tags.bool, tags.null], color: dark ? '#edc495' : '#8a4e13' },
    { tag: tags.comment, color: dark ? '#a1b2a6' : '#617267', fontStyle: 'italic' },
    { tag: [tags.function(tags.variableName), tags.typeName], color: dark ? '#9bd3e5' : '#1e6177' },
    { tag: tags.heading, fontWeight: 'bold' }, { tag: tags.link, textDecoration: 'underline' },
    { tag: tags.invalid, textDecoration: 'underline wavy' },
  ]))];
  editorThemes.set(theme, extension);
  return extension;
}
// A buffer's EditorState survives view unmounts. Reuse its theme slot on remount.
const themeSlot = new Compartment();

/** Own one instance per editor view. Reconfiguration transactions preserve history and selection. */
export class EditorThemeBinding {
  private pending?: EffectiveTheme;
  constructor(private readonly view: EditorView, private readonly composing: () => boolean = () => view.composing) {}
  set(theme: EffectiveTheme): void {
    this.pending = theme;
    if (this.composing()) return;
    const current = themeSlot.get(this.view.state);
    const extension = editorTheme(theme);
    if (current === extension) { this.pending = undefined; return; }
    this.view.dispatch({ effects: current === undefined
      ? StateEffect.appendConfig.of(themeSlot.of(extension)) : themeSlot.reconfigure(extension),
      annotations: Transaction.addToHistory.of(false) });
    this.pending = undefined;
  }
  /** Call after the existing BufferStore composition-end transaction, never force a composition commit. */
  compositionEnded(): void { if (this.pending) this.set(this.pending); }
}
