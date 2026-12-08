export interface ReaderError {
  readonly code: string;
  readonly scope: 'document' | 'resource' | 'diagram' | 'session';
  readonly messageKey: string;
  readonly retryable: boolean;
  readonly operationId: string;
  readonly detail?: Readonly<{ limit?: number; actual?: number; resourceLabel?: string; resourceReason?: string; resourceBase?: string }>;
}

export class ReaderFailure extends Error {
  constructor(readonly error: ReaderError) {
    super(error.messageKey);
    this.name = 'ReaderFailure';
  }
}

export function readerError(
  code: string,
  operationId: string,
  options: Partial<Omit<ReaderError, 'code' | 'operationId'>> = {},
): ReaderError {
  return Object.freeze({
    code, scope: 'document', messageKey: `error.${code.toLowerCase()}`,
    retryable: false, operationId, ...options,
    ...(options.detail ? { detail: Object.freeze({ ...options.detail }) } : {}),
  });
}

export function isMissingFileError(error?: ReaderError | null): boolean {
  return error?.code === 'FILE_MISSING' || error?.code === 'FILE_NOT_FOUND';
}

export function normalizeError(cause: unknown, operationId: string): ReaderError {
  if (cause instanceof ReaderFailure) return cause.error;
  // Do not copy arbitrary exception messages, paths, or stacks into UI events.
  if (cause instanceof Error && cause.name === 'AbortError') return readerError('CANCELLED', operationId);
  return readerError('RENDER_FAILED', operationId, { retryable: true });
}
