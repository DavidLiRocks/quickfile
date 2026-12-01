import { EditorSelection, type ChangeSpec, type TransactionSpec } from '@codemirror/state';
import { type ApplyResult, BufferStore } from './buffers';

export type SourceCommand =
  | { type: 'insert'; text: string }
  | { type: 'replace'; ranges: readonly { from: number; to: number; text: string }[]; expectedRevision: number }
  | { type: 'format'; text: string; expectedRevision: number }
  | { type: 'markdown'; action: 'bold' | 'italic' | 'link' | 'quote' | 'bullet-list' | 'ordered-list' | 'inline-code' | 'code-block' }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6 }
  | { type: 'html-tag'; tag: string };

/** Source offsets only. Each command is one non-typing transaction and one undo group. */
export function executeSourceCommand(store: BufferStore, id: string, command: SourceCommand): ApplyResult {
  if (store.isComposing(id)) return { accepted: false, reason: 'COMPOSING' };
  const buffer = store.get(id), state = buffer.state;
  if (!buffer.writable) return { accepted: false, reason: 'READ_ONLY' };
  if (command.type === 'format') return store.formatSource(id, command.expectedRevision, command.text);
  if ((command.type === 'markdown' || command.type === 'heading') && buffer.kind !== 'markdown'
    || command.type === 'html-tag' && buffer.kind !== 'html') return { accepted: false, reason: 'UNSUPPORTED_COMMAND' };
  let spec: TransactionSpec;
  if (command.type === 'replace') {
    if (command.expectedRevision !== buffer.revision) return { accepted: false, reason: 'CONTENT_CHANGED' };
    const sorted = [...command.ranges].sort((a, b) => a.from - b.from || a.to - b.to);
    let end = -1;
    for (const range of sorted) {
      if (!Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) || range.from < 0 || range.to < range.from || range.to > state.doc.length || range.from < end) return { accepted: false, reason: 'INVALID_RANGE' };
      end = range.to;
    }
    spec = { changes: sorted.map(r => ({ from: r.from, to: r.to, insert: r.text })) };
  } else if (command.type === 'heading' || command.type === 'markdown' && ['quote', 'bullet-list', 'ordered-list'].includes(command.action)) {
    const lines = new Set<number>();
    for (const range of state.selection.ranges) {
      const first = state.doc.lineAt(range.from).number;
      const last = state.doc.lineAt(range.to > range.from && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to).number;
      for (let line = first; line <= last; line++) lines.add(line);
    }
    const changes: ChangeSpec[] = [...lines].sort((a, b) => a - b).map((line, index) => {
      const source = state.doc.line(line);
      const prefix = command.type === 'heading' ? '#'.repeat(command.level) + ' ' : command.action === 'quote' ? '> ' : command.action === 'ordered-list' ? `${index + 1}. ` : '- ';
      const existing = command.type === 'heading' ? /^(?:#{1,6})\s+/.exec(source.text)?.[0].length ?? 0 : 0;
      return { from: source.from, to: source.from + existing, insert: prefix };
    });
    spec = { changes };
  } else {
    let before = '', after = '';
    if (command.type === 'html-tag') {
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(command.tag) || /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(command.tag)) return { accepted: false, reason: 'INVALID_TAG' };
      before = `<${command.tag}>`; after = `</${command.tag}>`;
    } else if (command.type === 'markdown') {
      [before, after] = command.action === 'bold' ? ['**', '**'] : command.action === 'italic' ? ['*', '*'] : command.action === 'link' ? ['[', '](url)'] : command.action === 'code-block' ? ['```\n', '\n```'] : ['`', '`'];
    }
    spec = state.changeByRange(range => {
      const selected = state.sliceDoc(range.from, range.to);
      let prefix = before, suffix = after;
      if (command.type === 'markdown' && (command.action === 'inline-code' || command.action === 'code-block')) {
        let longest = 0;
        for (const match of selected.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
        const delimiter = '`'.repeat(Math.max(command.action === 'code-block' ? 3 : 1, longest + 1));
        const pad = command.action === 'code-block' ? '\n' : selected.startsWith('`') || selected.endsWith('`') ? ' ' : '';
        const lead = command.action === 'code-block' && range.from > state.doc.lineAt(range.from).from ? '\n' : '';
        const tail = command.action === 'code-block' && range.to < state.doc.lineAt(range.to).to ? '\n' : '';
        prefix = lead + delimiter + pad; suffix = pad + delimiter + tail;
      }
      const insert = command.type === 'insert' ? command.text : prefix + selected + suffix;
      const from = range.from + prefix.length, to = command.type === 'insert' ? range.from + insert.length : from + selected.length;
      return { changes: { from: range.from, to: range.to, insert }, range: command.type === 'insert' ? EditorSelection.cursor(to) : EditorSelection.range(range.anchor <= range.head ? from : to, range.anchor <= range.head ? to : from) };
    });
  }
  return store.apply(id, { ...spec, userEvent: 'input.tool' });
}
