import { parseMarkdownBytes } from '../renderers/markdown/parser';
import type { MarkdownWorkerRequest, MarkdownWorkerResponse } from '../renderers/markdown/model';

const scope = self as unknown as { onmessage: ((event: MessageEvent<MarkdownWorkerRequest>) => void) | null; postMessage(message: MarkdownWorkerResponse): void };
scope.onmessage = ({ data }) => {
  const stamp = { documentId: data.documentId, generation: data.generation };
  try { scope.postMessage({ ...stamp, result: parseMarkdownBytes(data.bytes) }); }
  catch (cause) { scope.postMessage({ ...stamp, error: cause instanceof Error ? cause.message : 'MARKDOWN_PARSE_FAILED' }); }
};
