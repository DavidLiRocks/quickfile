import type { EngineId } from './contracts';
import { DIAGRAM_CONFIG_VERSION, ENGINE_VERSIONS, SVG_POLICY_VERSION } from './registry';

export type DiagramTheme = 'light' | 'dark';
export interface CachedDiagram {
  readonly svg: string;
  readonly nodes: number;
  readonly width: number;
  readonly height: number;
  readonly diagramType: string;
  readonly warnings: readonly string[];
}
export const DIAGRAM_CACHE_BYTES = 16 * 1024 * 1024;

export async function diagramCacheKey(engine: EngineId, source: string, theme: DiagramTheme,
  versions: Readonly<{ engine?: string; config?: string; svgPolicy?: string }> = {}): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([
    engine, versions.engine ?? ENGINE_VERSIONS[engine], theme,
    versions.config ?? DIAGRAM_CONFIG_VERSION, versions.svgPolicy ?? SVG_POLICY_VERSION, source,
  ]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

/** SVG strings only. Object URLs and decoded images belong to visible block leases. */
export class DiagramCache {
  private readonly entries = new Map<string, { value: CachedDiagram; bytes: number }>();
  private bytes = 0;
  readonly budget: number;
  constructor(budget = DIAGRAM_CACHE_BYTES) { this.budget = Math.max(0, Math.min(DIAGRAM_CACHE_BYTES, Math.floor(budget) || 0)); }
  get(key: string): CachedDiagram | undefined {
    const entry = this.entries.get(key); if (!entry) return;
    this.entries.delete(key); this.entries.set(key, entry); return entry.value;
  }
  set(key: string, value: CachedDiagram): boolean {
    const bytes = new TextEncoder().encode(value.svg).length;
    this.delete(key);
    if (bytes > this.budget) return false;
    while (this.bytes + bytes > this.budget) this.delete(this.entries.keys().next().value!);
    this.entries.set(key, { value: Object.freeze({ ...value, warnings: Object.freeze([...value.warnings]) }), bytes });
    this.bytes += bytes; return true;
  }
  delete(key: string): void {
    const entry = this.entries.get(key); if (!entry) return;
    this.bytes -= entry.bytes; this.entries.delete(key);
  }
  clear(): void { this.entries.clear(); this.bytes = 0; }
  snapshot(): Readonly<{ bytes: number; entries: number; budget: number }> { return { bytes: this.bytes, entries: this.entries.size, budget: this.budget }; }
}
