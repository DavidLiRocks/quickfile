import type { HtmlHighlightGeometry } from './html-range-highlight';
import type { PreviewStamp } from '../formatters/contracts';
/** Rectangles are finite viewport coordinates, never DOM or arbitrary frame data. */
export function validHtmlHighlightGeometry(value: unknown): value is HtmlHighlightGeometry {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && Object.keys(v).every(key => keys.includes(key));
  const finite = (v: unknown, positive = false) => typeof v === 'number' && Number.isFinite(v) && (positive ? v > 0 : v >= 0) && v <= 32768;
  if (!object(value) || !exact(value, ['mode', 'sequence', 'viewport', 'rects']) || !['css', 'rects'].includes(value.mode as string)
    || !Number.isSafeInteger(value.sequence) || (value.sequence as number) < 1 || (value.sequence as number) > 1e12
    || !object(value.viewport) || !exact(value.viewport, ['width', 'height']) || !finite(value.viewport.width, true) || !finite(value.viewport.height, true)
    || !Array.isArray(value.rects) || value.rects.length > 200) return false;
  const viewport = value.viewport;
  return value.rects.every(rect => object(rect) && exact(rect, ['x', 'y', 'width', 'height']) && finite(rect.x) && finite(rect.y) && finite(rect.width, true) && finite(rect.height, true)
    && (rect.x as number) + (rect.width as number) <= (viewport.width as number) + 0.01 && (rect.y as number) + (rect.height as number) <= (viewport.height as number) + 0.01);
}
export interface HtmlSearchEnvelope {
  channel: 'qf-preview-search'; version: 1; sessionToken: string; generation: number; stamp: PreviewStamp; requestId: string;
  type: 'SEARCH' | 'SEARCH_RESULT' | 'NAVIGATE_MATCH' | 'CLEAR_SEARCH'; payload: Record<string, unknown>;
}
/** Separate bounded channel: existing HTML navigation/link validation stays unchanged. */
export function validHtmlSearchEnvelope(value: unknown, direction: 'parent' | 'frame'): value is HtmlSearchEnvelope {
  const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && Object.keys(v).every(key => keys.includes(key));
  const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9-]{1,128}$/.test(v);
  const integer = (v: unknown, maximum: number) => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= maximum;
  if (!object(value) || !exact(value, ['channel', 'version', 'sessionToken', 'generation', 'stamp', 'requestId', 'type', 'payload'])
    || value.channel !== 'qf-preview-search' || value.version !== 1 || typeof value.sessionToken !== 'string' || !/^[a-zA-Z0-9-]{16,128}$/.test(value.sessionToken)
    || !integer(value.generation, Number.MAX_SAFE_INTEGER) || !id(value.requestId) || !object(value.stamp) || !object(value.payload)) return false;
  const stamp = value.stamp, p = value.payload;
  if (!exact(stamp, ['documentId', 'rendererGeneration', 'bufferRevision', 'requestId']) || typeof stamp.documentId !== 'string' || !stamp.documentId.length || stamp.documentId.length > 256
    || stamp.rendererGeneration !== value.generation || !integer(stamp.bufferRevision, Number.MAX_SAFE_INTEGER) || !id(stamp.requestId)) return false;
  if (direction === 'parent') {
    if (value.type === 'SEARCH') return exact(p, ['text', 'caseSensitive']) && typeof p.text === 'string' && p.text.length > 0 && p.text.length <= 1024 && typeof p.caseSensitive === 'boolean';
    if (value.type === 'NAVIGATE_MATCH') return exact(p, ['index', 'searchRequestId']) && integer(p.index, 4999) && id(p.searchRequestId);
    return value.type === 'CLEAR_SEARCH' && exact(p, []);
  }
  if (value.type !== 'SEARCH_RESULT') return false;
  if (p.operation === 'search') return exact(p, ['operation', 'count', 'status', 'truncated', 'searchedUnits', 'totalUnits']) && integer(p.count, 5000)
    && ['ok', 'no-text', 'limited', 'error'].includes(p.status as string) && typeof p.truncated === 'boolean' && integer(p.searchedUnits, 5_242_880) && integer(p.totalUnits, 5_242_880)
    && (p.status !== 'no-text' || p.count === 0);
  if (p.operation === 'geometry') return exact(p, ['operation', 'searchRequestId', 'index', 'geometry']) && id(p.searchRequestId) && integer(p.index, 4999) && validHtmlHighlightGeometry(p.geometry);
  return p.operation === 'navigate' && exact(p, ['operation', 'accepted', 'reason', 'geometry']) && typeof p.accepted === 'boolean'
    && (p.accepted ? p.reason === 'OK' && validHtmlHighlightGeometry(p.geometry) : p.reason !== 'OK' && p.geometry === null)
    && ['OK', 'STALE_RESULT', 'MATCH_NOT_FOUND', 'MATCH_NOT_VISIBLE', 'STALE_TEXT', 'CANCELLED', 'ERROR'].includes(p.reason as string);
}
