import type { RatioAnchor } from '../../domain/document';
export interface HtmlFrameEnvelope {
  version: 1; sessionToken: string; generation: number; requestId?: string;
  type: 'READY' | 'POSITION' | 'LINK' | 'DIAGNOSTIC' | 'NAVIGATE' | 'MEASURE' | 'READ_TEXT' | 'SELECTION' | 'SHARE_SELECTION';
  payload: Record<string, unknown>;
}
/** Self-contained so exactly the same validator can be embedded in the nonce bridge. */
export function validHtmlEnvelope(value: unknown, direction: 'parent' | 'frame'): value is HtmlFrameEnvelope {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && Object.keys(v).every(key => keys.includes(key));
  const id = (v: unknown) => typeof v === 'string' && /^qf-[abl]-[a-z0-9-]{1,96}$/.test(v);
  const ratio = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  if (!object(value) || !Object.keys(value).every(k => ['version', 'sessionToken', 'generation', 'requestId', 'type', 'payload'].includes(k))
    || value.version !== 1 || typeof value.sessionToken !== 'string' || !/^[a-zA-Z0-9-]{16,128}$/.test(value.sessionToken)
    || !Number.isSafeInteger(value.generation) || (value.generation as number) < 0 || !object(value.payload)) return false;
  if (value.requestId !== undefined && (typeof value.requestId !== 'string' || !/^qf-r-\d{1,12}$/.test(value.requestId))) return false;
  const p = value.payload;
  const anchor = () => (p.anchorId === null || id(p.anchorId)) && ratio(p.ratio) && ratio(p.fallbackRatio);
  if (direction === 'parent') {
    if (value.type === 'SHARE_SELECTION') return value.requestId === undefined && exact(p, ['enabled']) && typeof p.enabled === 'boolean';
    if (!value.requestId) return false;
    return value.type === 'MEASURE' || value.type === 'READ_TEXT' ? exact(p, []) : value.type === 'NAVIGATE' && exact(p, ['anchorId', 'ratio', 'fallbackRatio']) && anchor();
  }
  if (value.type === 'SELECTION') {
    if (value.requestId !== undefined || !exact(p, p.key === undefined ? ['sequence', 'selection'] : ['sequence', 'selection', 'key'])
        || !Number.isSafeInteger(p.sequence) || (p.sequence as number) < 1 || (p.key !== undefined && p.key !== 'Tab' && p.key !== 'Escape')) return false;
    if (p.selection === null) return p.key === undefined;
    const s = p.selection;
    if (!object(s) || !exact(s, ['left', 'top', 'right', 'bottom', 'text', 'tooLarge'])) return false;
    const coordinate = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 32_768;
    return coordinate(s.left) && coordinate(s.top) && coordinate(s.right) && coordinate(s.bottom)
      && s.left <= s.right && s.top < s.bottom
      && (s.tooLarge === true ? s.text === null : s.tooLarge === false && typeof s.text === 'string' &&
        s.text.length > 0 && s.text.length <= 65_536 && new TextEncoder().encode(s.text).length <= 65_536);
  }
  if (value.type === 'READY') return value.requestId === undefined && exact(p, ['empty']) && typeof p.empty === 'boolean';
  if (value.type === 'POSITION') return exact(p, ['anchorId', 'ratio', 'fallbackRatio', 'headingId']) && anchor() && (p.headingId === null || id(p.headingId));
  if (value.type === 'LINK') return value.requestId === undefined && exact(p, ['linkId']) && id(p.linkId);
  if (value.type === 'DIAGNOSTIC') return value.requestId === undefined && exact(p, ['code']) && ['ANCHOR_MISSING', 'HTML_EMPTY', 'RESOURCE_DECODE_FAILED'].includes(p.code as string);
  return false;
}
export function acceptHtmlMessage(event: Pick<MessageEvent, 'source' | 'data'>, source: Window | null, token: string, generation: number): event is MessageEvent<HtmlFrameEnvelope> {
  return !!source && event.source === source && validHtmlEnvelope(event.data, 'frame') && event.data.sessionToken === token && event.data.generation === generation;
}
export function normalizeHtmlAnchor(anchor: RatioAnchor): RatioAnchor {
  const ratio = (n: number) => Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
  return Object.freeze({ id: typeof anchor.id === 'string' && /^qf-[ab]-[a-z0-9-]{1,96}$/.test(anchor.id) ? anchor.id : null,
    ratio: ratio(anchor.ratio), fallbackRatio: ratio(anchor.fallbackRatio) });
}
/** Per-message limits prevent untrusted floods from invoking application services. */
export class HtmlMessageRateLimit {
  private since = 0; private counts = new Map<string, number>();
  accept(type: string, now = performance.now()): boolean {
    if (now - this.since >= 1000) { this.since = now; this.counts.clear(); }
    const count = (this.counts.get(type) ?? 0) + 1; this.counts.set(type, count);
    return count <= (type === 'POSITION' ? 30 : type === 'SELECTION' ? 16 : 8);
  }
}
