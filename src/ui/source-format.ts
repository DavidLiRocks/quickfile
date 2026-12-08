import type { DiagnosticStore } from '../app/diagnostic-store';
import type { BufferStore } from '../editor/buffers';
import type { EditorHost } from '../editor/host';
import { sameStamp, type FormatReply, type PreviewStamp } from '../formatters/contracts';
import { messageRef, type MessageRef } from '../i18n/app';

interface Options {
  buffers: BufferStore;
  editor: EditorHost;
  diagnostics: DiagnosticStore;
  feedback(message: MessageRef): void;
  reason(code: string): MessageRef;
}

export function applySourceFormat(reply: FormatReply, stamp: PreviewStamp, options: Options): void {
  if (!sameStamp(reply.stamp, stamp)) return;
  const { documentId, bufferRevision, requestId } = stamp;
  const { buffers, editor, diagnostics, feedback, reason } = options;
  if (!buffers.has(documentId) || buffers.get(documentId).revision !== bufferRevision || buffers.isComposing(documentId)) {
    feedback(reason('CONTENT_CHANGED'));
    return;
  }
  if (!reply.ok) {
    if (reply.code !== 'CANCELLED') {
      feedback(messageRef('editor.formatFailed', { detail: reply.message }));
      const identity = { documentId, category: 'format' as const, generation: diagnostics.currentIdentity(documentId, 'format')?.generation, bufferRevision, requestId };
      if (diagnostics.begin(identity)) diagnostics.add({ ...identity, id: 'workspace-source-format', code: `FORMAT_${reply.code}`, severity: 'error', message: reply.message });
    }
    return;
  }
  const result = editor.execute({ type: 'format', expectedRevision: bufferRevision, text: reply.text });
  if (result.accepted) diagnostics.remove(documentId, 'format', 'workspace-source-format');
  else feedback(reason(result.reason));
}
