declare module '*sequence-loader' {
  export function loadSequence(raphael: unknown, underscore: unknown): any;
}
declare module 'raphael' { const Raphael: any; export default Raphael }
declare module 'underscore' { const underscore: any; export default underscore }
declare module 'markdown-it-task-lists' {
  import type { MarkdownIt } from 'markdown-it';
  const taskLists: (md: MarkdownIt, options?: { enabled?: boolean; label?: boolean; labelAfter?: boolean }) => void;
  export default taskLists;
}
