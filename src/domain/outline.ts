export type OutlineTarget =
  | Readonly<{ kind: 'pdf'; page: number; x: number | null; y: number | null }>
  | Readonly<{ kind: 'markdown'; blockId: string; sourceLine: number }>
  | Readonly<{ kind: 'html'; anchorId: string }>;

export interface OutlineItem {
  readonly id: string;
  readonly label: string;
  readonly level: number;
  readonly target: OutlineTarget | null;
  readonly children: readonly OutlineItem[];
}
