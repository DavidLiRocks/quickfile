import { sameStamp, type PreviewStamp } from '../formatters/contracts';

/** One in-memory query for the active document. Never reuse preview offsets for edits. */
export class FindSession {
  text = '';
  replacement = '';
  caseSensitive = false;
  private position?: { scope: 'source'; revision: number; index: number }
    | { scope: 'preview'; stamp: PreviewStamp; index: number };

  clearPosition(): void {
    this.position = undefined;
  }

  rememberSource(revision: number, index: number): void {
    this.position = { scope: 'source', revision, index };
  }

  sourceIndex(revision: number): number | undefined {
    const position = this.position;
    return position?.scope === 'source' && position.revision === revision ? position.index : undefined;
  }

  rememberPreview(stamp: PreviewStamp, index: number): void {
    this.position = { scope: 'preview', stamp, index };
  }

  previewIndex(stamp: PreviewStamp): number | undefined {
    const position = this.position;
    return position?.scope === 'preview' && sameStamp(position.stamp, stamp) ? position.index : undefined;
  }
}
