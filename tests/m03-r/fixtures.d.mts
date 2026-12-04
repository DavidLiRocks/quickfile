export interface OriginalPreviewFixture {
  id: string;
  file: string;
  kind: 'html' | 'markdown';
  sha256: string;
  bytes: number;
  lines: number;
  headings: number;
  text: string;
}
export function sha256(value: string | Uint8Array): string;
export const originals: readonly Omit<OriginalPreviewFixture, 'file' | 'text'>[];
export function verifyOriginals(root?: string): Promise<{ manifestSha256: string; fixtures: OriginalPreviewFixture[] }>;
export const previewExtraInputs: readonly string[];
export function previewInputInventory(root?: string): Promise<Array<{path: string; sha256: string}>>;
export function verifyPreviewInputs(expected: readonly {path: string; sha256: string}[], root?: string): Promise<unknown>;
