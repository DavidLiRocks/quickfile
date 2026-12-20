import { Prec, type Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { FormatLanguage } from '../formatters/contracts';

export async function languageExtensions(language: FormatLanguage | 'text'): Promise<Extension[]> {
  let grammar: Extension = [];
  switch (language) {
    case 'json': grammar = (await import('@codemirror/lang-json')).json(); break;
    case 'xml': grammar = (await import('@codemirror/lang-xml')).xml(); break;
    case 'javascript': case 'jsx': case 'typescript': case 'tsx': grammar = (await import('@codemirror/lang-javascript')).javascript({ typescript: language === 'typescript' || language === 'tsx', jsx: language === 'jsx' || language === 'tsx' }); break;
    case 'css': grammar = (await import('@codemirror/lang-css')).css(); break;
    case 'python': grammar = (await import('@codemirror/lang-python')).python(); break;
    case 'go': grammar = (await import('@codemirror/lang-go')).go(); break;
    case 'html': grammar = (await import('@codemirror/lang-html')).html(); break;
  }
  return [grammar, syntaxHighlighting(defaultHighlightStyle, { fallback: true })];
}

// Prepare search bindings with the text buffer, before its first editor mount.
// Keep the host's default bindings ahead of the search shortcuts.
export async function editorExtensions(language: FormatLanguage | 'text'): Promise<Extension[]> {
  const [extensions, { searchKeymap }] = await Promise.all([languageExtensions(language), import('@codemirror/search')]);
  return [...extensions, Prec.low(keymap.of(searchKeymap))];
}
