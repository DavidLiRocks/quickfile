export type OutlineTarget =
  | Readonly<{ kind: 'pdf'; page: number; x: number | null; y: number | null }>
  | Readonly<{ kind: 'markdown'; blockId: string; sourceLine: number }>
  | Readonly<{ kind: 'html'; anchorId: string }>;

export interface OutlineItem {
  readonly id: string;
  readonly label: string;
  readonly level: number;
  /** A confirmed title remains a valid anchor even when omitted from the reading outline. */
  readonly documentTitle?: true;
  readonly target: OutlineTarget | null;
  readonly children: readonly OutlineItem[];
}
