import { EditorSelection, EditorState, StateField } from '@codemirror/state';
import { BufferStore } from '../../src/editor/buffers';
import { EditorHost } from '../../src/editor/host';
import { languageExtensions } from '../../src/editor/languages';

const buffers = new BufferStore();
const marker = StateField.define({ create: () => 'kept', update: v => v });
const open = (id: string, text: string, writable = true) => buffers.open({ documentId: id, bytes: new TextEncoder().encode(text), baseVersion: `base-${id}`, writable, kind: 'code', language: 'javascript', extensions: [marker, EditorState.tabSize.of(8)] });
const long = Array.from({ length: 250 }, (_, i) => `const row${i} = '${'x'.repeat(140)}';`).join('\n');
open('a', long); open('b', 'const other = 2;'); open('ro', 'readonly', false);
const language = await languageExtensions('javascript');
// Caller-supplied language configuration must survive host mount/reconfiguration.
const syntax = buffers.prepareFromDisk({ documentId: 'a', bytes: new TextEncoder().encode(long), writable: true, baseVersion: 'base-a', kind: 'code', language: 'javascript', extensions: [marker, EditorState.tabSize.of(8), ...language] });
buffers.replaceFromDisk(syntax, { expected: buffers.captureVersion('a') });
const notifications: string[] = [];
const host = new EditorHost(buffers, 'a', document.querySelector<HTMLElement>('#editor')!, result => notifications.push(result.accepted ? 'ok' : result.reason));
const harness = { buffers, host, marker, notifications, long, EditorSelection,
  state: () => ({ id: host.documentId, text: host.view.state.doc.toString(), selection: host.view.state.selection.toJSON(), tabSize: host.view.state.tabSize, marker: host.view.state.field(marker, false), wrap: host.view.lineWrapping, editable: host.view.contentDOM.contentEditable, revision: buffers.get(host.documentId!).revision }),
  mount: (id = 'a') => host.mount(document.querySelector<HTMLElement>('#editor')!, id),
};
declare global { interface Window { editorLifecycle: typeof harness; editorLifecycleReady: boolean } }
window.editorLifecycle = harness; window.editorLifecycleReady = true;
