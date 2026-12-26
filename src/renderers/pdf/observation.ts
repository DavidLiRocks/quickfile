import type { RangeSource } from './range-transport';

export type PdfStage = 'range' | 'worker' | 'document' | 'first-page' | 'outline' | 'paint' | 'text' | 'text-layer' | 'restore' | 'destroy';
export interface PdfObservation {
  stage: PdfStage;
  status: 'start' | 'ok' | 'error' | 'cancelled' | 'timeout';
  page?: number;
  offset?: number;
  length?: number;
}

export type PdfObserver = (event: PdfObservation) => void;

/** Observe IPC return and cancellation without retaining bytes or read tokens. */
export function observeRanges(source: RangeSource, observe: PdfObserver): RangeSource {
  return {
    size: source.size,
    close: () => source.close(),
    async read(offset, length, signal) {
      observe({ stage: 'range', status: 'start', offset, length });
      try {
        const bytes = await source.read(offset, length, signal);
        observe({ stage: 'range', status: 'ok', offset, length });
        return bytes;
      } catch (error) {
        observe({ stage: 'range', status: signal.aborted ? 'cancelled' : 'error', offset, length });
        throw error;
      }
    },
  };
}
