import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state';
import type { ApplyResult, BufferStore } from './buffers';

export type BaseCommand =
  | { type: 'insert'; text: string }
  | { type: 'replace'; ranges: readonly { from: number; to: number; text: string }[]; expectedRevision: number }
  | { type: 'format'; text: string; expectedRevision: number }
  | { type: 'markdown-edit'; prepare(state: EditorState): TransactionSpec | null }
  | { type: 'html-tag'; tag: string };

/** Source offsets only. Each command is one non-typing transaction and one undo group. */
export function executeBaseCommand(store: BufferStore, id: string, command: BaseCommand): ApplyResult {
  if (store.isComposing(id)) return { accepted: false, reason: 'COMPOSING' };
  const buffer = store.get(id), state = buffer.state;
  if (!buffer.writable) return { accepted: false, reason: 'READ_ONLY' };
  if (command.type === 'format') return store.formatSource(id, command.expectedRevision, command.text);
  if (command.type === 'markdown-edit' && buffer.kind !== 'markdown'
    || command.type === 'html-tag' && buffer.kind !== 'html') return { accepted: false, reason: 'UNSUPPORTED_COMMAND' };
  let spec: TransactionSpec;
  if (command.type === 'markdown-edit') {
    const prepared = command.prepare(state);
    if (!prepared) return { accepted: false, reason: 'CONTENT_CHANGED' };
    spec = prepared;
  } else if (command.type === 'replace') {
    if (command.expectedRevision !== buffer.revision) return { accepted: false, reason: 'CONTENT_CHANGED' };
    const sorted = [...command.ranges].sort((a, b) => a.from - b.from || a.to - b.to);
    let end = -1;
    for (const range of sorted) {
      if (!Number.isSafeInteger(range.from) || !Number.isSafeInteger(range.to) || range.from < 0 || range.to < range.from || range.to > state.doc.length || range.from < end) return { accepted: false, reason: 'INVALID_RANGE' };
      end = range.to;
    }
    spec = { changes: sorted.map(r => ({ from: r.from, to: r.to, insert: r.text })) };
  } else {
    let before = '', after = '';
    if (command.type === 'html-tag') {
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(command.tag) || /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(command.tag)) return { accepted: false, reason: 'INVALID_TAG' };
      before = `<${command.tag}>`; after = `</${command.tag}>`;
    }
    spec = state.changeByRange(range => {
      const selected = state.sliceDoc(range.from, range.to);
      const insert = command.type === 'insert' ? command.text : before + selected + after;
      const from = range.from + before.length, to = from + selected.length;
      return { changes: { from: range.from, to: range.to, insert }, range: command.type === 'insert' ? EditorSelection.cursor(range.from + insert.length) : EditorSelection.range(range.anchor <= range.head ? from : to, range.anchor <= range.head ? to : from) };
    });
  }
  return store.apply(id, { ...spec, userEvent: 'input.tool' });
}
