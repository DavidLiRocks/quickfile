import { Compartment, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { EffectiveTheme } from './theme';

// CodeMirror keeps mounted style modules for the lifetime of their document.
const editorThemes = new Map<EffectiveTheme, Extension>();
export function editorTheme(theme: EffectiveTheme): Extension {
  const cached = editorThemes.get(theme);
  if (cached) return cached;
  const dark = theme === 'dark';
  const extension = [EditorView.theme({
    '&': { backgroundColor: dark ? '#202722' : '#fff', color: dark ? '#dce5dc' : '#25372c', direction: 'ltr' },
    '.cm-content': { caretColor: dark ? '#dce5dc' : '#25372c' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: dark ? '#dce5dc' : '#25372c' },
    '.cm-gutters': { backgroundColor: dark ? '#19211c' : '#f4f6f2', color: dark ? '#aab9ad' : '#68756a', borderColor: dark ? '#354238' : '#dce2d8' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: dark ? '#405d4b' : '#cee4d5' },
    '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: dark ? '#29382e' : '#edf4ed' },
    '.cm-matchingBracket': { outline: `1px solid ${dark ? '#8fbda0' : '#477656'}` },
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
/** Own one instance per editor view. Reconfiguration transactions preserve history and selection. */
export class EditorThemeBinding {
  private readonly compartment = new Compartment();
  private pending?: EffectiveTheme;
  private applied?: EffectiveTheme;
  constructor(private readonly view: EditorView, private readonly composing: () => boolean = () => view.composing) {}
  set(theme: EffectiveTheme): void {
    this.pending = theme;
    if (this.composing()) return;
    if (this.applied === theme && this.compartment.get(this.view.state) !== undefined) { this.pending = undefined; return; }
    const extension = editorTheme(theme);
    this.view.dispatch({ effects: this.compartment.get(this.view.state) === undefined
      ? StateEffect.appendConfig.of(this.compartment.of(extension)) : this.compartment.reconfigure(extension),
      annotations: Transaction.addToHistory.of(false) });
    this.applied = theme; this.pending = undefined;
  }
  /** Call after the existing BufferStore composition-end transaction, never force a composition commit. */
  compositionEnded(): void { if (this.pending) this.set(this.pending); }
}
