import { parseFragment, serialize, type DefaultTreeAdapterTypes as P } from 'parse5';
import { LIMITS } from '../../domain/limits';
import { parseDataImage } from '../../resources/data-image';
import { htmlFailure, linkReference, relativeReference, type HtmlParseOptions, type HtmlResourceBytes, type ResourceLoader, type HtmlResourceDiagnostic } from './model';

const fontMimes = ['font/woff', 'font/woff2', 'font/ttf', 'font/otf'];
const imageMimes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'];
export function encodeData(mime: string, bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 16384) parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
  return `data:${mime};base64,${btoa(parts.join(''))}`;
}
export function decodePassiveData(reference: string): { mime: string; bytes: Uint8Array<ArrayBuffer> } {
  if (/^data:image\//i.test(reference)) return parseDataImage(reference);
  if (reference.length > Math.ceil(LIMITS.resourceBytes * 4 / 3) + 128) return htmlFailure('RESOURCE_BUDGET');
  const match = /^data:(font\/(?:woff2?|ttf|otf));base64,([a-zA-Z\d+/]*={0,2})$/.exec(reference);
  if (!match || match[2].length % 4 !== 0) return htmlFailure('RESOURCE_TYPE');
  const bytes = Uint8Array.from(atob(match[2]), c => c.charCodeAt(0));
  if (bytes.length > LIMITS.resourceBytes) return htmlFailure('RESOURCE_BUDGET');
  return { mime: match[1], bytes };
}
export function validateFont(mime: string, bytes: Uint8Array): void {
  const signature = String.fromCharCode(...bytes.subarray(0, 4));
  const valid = mime === 'font/woff' ? signature === 'wOFF' : mime === 'font/woff2' ? signature === 'wOF2'
    : mime === 'font/otf' ? signature === 'OTTO' : mime === 'font/ttf' && [0, 1, 0, 0].every((n, i) => bytes[i] === n);
  if (!valid || bytes.length < 12) htmlFailure('RESOURCE_TYPE');
}
const svgTags = new Set(['svg', 'g', 'defs', 'symbol', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'textPath', 'title', 'desc', 'clipPath', 'mask', 'linearGradient', 'radialGradient', 'stop', 'pattern', 'marker']);
const svgAttrs = new Set(('xmlns id viewBox width height x y x1 y1 x2 y2 cx cy r rx ry dx dy d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray opacity color font-family font-size font-weight text-anchor dominant-baseline offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod clip-path clipPathUnits mask maskUnits patternUnits patternTransform marker-start marker-mid marker-end markerWidth markerHeight refX refY orient preserveAspectRatio href').split(' '));
/** Non-executing worker parse. A passive subset excludes animations, external images,
 * CSS, foreignObject and external references before any browser image decoder sees it. */
export function sanitizeSvg(bytes: Uint8Array): { bytes: Uint8Array<ArrayBuffer>; nodes: number } {
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return htmlFailure('INVALID_UTF8'); }
  const tree = parseFragment(source); let nodes = 0;
  const count: Array<{ node: P.Node; depth: number }> = [{ node: tree, depth: 0 }];
  while (count.length) {
    const { node, depth } = count.pop()!;
    if (++nodes > LIMITS.renderedNodes || depth > 256) htmlFailure('RESOURCE_BUDGET');
    if ('childNodes' in node) for (const child of node.childNodes) count.push({ node: child, depth: depth + 1 });
    if ('tagName' in node && node.tagName === 'template') count.push({ node: (node as P.Template).content, depth: depth + 1 });
  }
  sanitizeSvgChildren(tree);
  if (!tree.childNodes.some(n => 'tagName' in n && n.tagName === 'svg')) htmlFailure('RESOURCE_TYPE');
  return { bytes: new TextEncoder().encode(serialize(tree)), nodes };
}

/** Both callers have already counted and depth-checked the entire input tree. */
export function sanitizeSvgChildren(root: Pick<P.ParentNode, 'childNodes'>): void {
  const queue = [root];
  while (queue.length) {
    const parent = queue.pop()!;
    for (const child of [...parent.childNodes]) {
      if ('tagName' in child) {
        if (child.namespaceURI !== 'http://www.w3.org/2000/svg' || !svgTags.has(child.tagName)) {
          parent.childNodes.splice(parent.childNodes.indexOf(child), 1); continue;
        }
        // SVG2 href takes precedence even when empty or rejected. Never fall
        // back to a legacy reference after rejecting the preferred target.
        const preferredHref = child.attrs.find(attr => attr.name === 'href' && !attr.prefix && !attr.namespace)
          ?? child.attrs.find(attr => attr.name === 'href' && attr.prefix === 'xlink');
        child.attrs = child.attrs.filter(attr => {
          if (attr.name === 'href') return false;
          if (!svgAttrs.has(attr.name) || attr.prefix && attr.prefix !== 'xlink' || attr.value.length > 8192 || /[<>\u0000-\u001f]/.test(attr.value)) return false;
          if (/url\s*\(/i.test(attr.value)) return /^url\(#[\w:.-]+\)$/.test(attr.value);
          return !/[\\]/.test(attr.value);
        });
        // HTML parsing assigns the SVG namespace without an xmlns attribute.
        // Standalone image XML needs it explicitly. Normalize author namespaces
        // and local xlink:href to SVG2 href, avoiding unbound XML prefixes.
        child.attrs = child.attrs.filter(attr => attr.name !== 'xmlns');
        if (preferredHref && /^#[\w:.-]+$/.test(preferredHref.value)) child.attrs.push({ name: 'href', value: preferredHref.value });
        if (child.tagName === 'svg') child.attrs.push({ name: 'xmlns', value: 'http://www.w3.org/2000/svg' });
        queue.push(child);
      } else if (child.nodeName !== '#text') parent.childNodes.splice(parent.childNodes.indexOf(child), 1);
    }
  }
}
export class HtmlResources {
  readonly diagnostics = new Set<string>();
  readonly resourceDiagnostics = new Map<string, HtmlResourceDiagnostic>();
  report(code: string, reference: string | null = null, baseResourceId: string | null = null, reason?: string): void {
    const reasons: Record<string, string> = {
      RESOURCE_REMOTE: '远程资源不会自动联网加载', RESOURCE_FORBIDDEN: '资源引用不符合本地被动资源规则',
      RESOURCE_OUTSIDE_ROOT: '资源位于授权根目录之外', RESOURCE_MISSING: '找不到本地资源', RESOURCE_NOT_FOUND: '找不到本地资源',
      RESOURCE_TYPE: '资源 MIME、签名或被动内容校验不通过', INVALID_UTF8: '资源不是有效 UTF-8',
      RESOURCE_BUDGET: '资源字节或解码节点超过预算', RESOURCE_INLINE_BUDGET: 'data 内联展开超过预算',
      CSS_IMPORT_CYCLE: 'CSS import 存在循环引用', CSS_IMPORT_DEPTH: 'CSS import 超过 8 层',
      CSS_IMPORT_UNSUPPORTED: 'CSS import 条件语法不受支持', CSS_IMPORT_INVALID: 'CSS import 语法无效',
      CSS_INVALID: 'CSS 语法无效，已降级', CSS_UNSUPPORTED: 'CSS 语法不受支持，已移除对应声明',
      CSS_MEDIA_INVALID: '媒体条件无效，已禁用对应样式', CSS_EXPANSION_BUDGET: 'CSS 递归展开超过预算',
      CSS_DEPTH: 'CSS 嵌套深度超过 256 层',
      RESOURCE_UNSUPPORTED: '该资源加载形式不受支持', LINK_FORBIDDEN: '链接协议或引用不受支持',
      FILE_CHANGED: '资源读取期间已变化', RESOURCE_UNAVAILABLE: '资源服务不可用或读取失败',
    };
    const label = reference === null ? null : /^data:/i.test(reference) ? '嵌入资源' : reference.slice(0, 8192);
    this.diagnostics.add(code);
    this.resourceDiagnostics.set(JSON.stringify([code, label, baseResourceId]), Object.freeze({ code, reference: label, baseResourceId, reason: reason ?? reasons[code] ?? '资源无法加载' }));
  }
  bytes = 0; nodes: number;
  private inlineCharacters = 0;
  private cssCharacters = 0;
  /** The data fallback repeats bytes in srcdoc. Bound that amplification independently
   * of the native unique-resource budget (base64 expansion is included). */
  reserveInline(characters: number): void {
    if (this.inlineCharacters + characters > Math.ceil(LIMITS.documentResourceBytes * 4 / 3) + 4096) htmlFailure('RESOURCE_INLINE_BUDGET');
    this.inlineCharacters += characters;
  }
  reserveCss(characters: number): void {
    if (this.cssCharacters + characters > LIMITS.documentResourceBytes) htmlFailure('CSS_EXPANSION_BUDGET');
    this.cssCharacters += characters;
  }
  addNodes(nodes: number): void {
    if (this.nodes + nodes > LIMITS.renderedNodes) htmlFailure('RESOURCE_BUDGET');
    this.nodes += nodes;
  }
  private readonly seen = new Set<string>();
  private readonly cache = new Map<string, Promise<HtmlResourceBytes>>();
  private readonly canonical = new Map<string, HtmlResourceBytes>();
  private readonly passiveCache = new Map<string, { url: string; nodes: number }>();
  constructor(private readonly load: ResourceLoader, private readonly signal: AbortSignal, nodes: number,
    readonly options: HtmlParseOptions = {}) { this.nodes = nodes; }
  hasRemoteResources = false;
  /** The browser loads these inside the isolated page. Never hand a remote URL to the file broker. */
  remoteUrl(reference: string): string | null {
    if (!this.options.allowScripts || !this.options.allowRemoteResources) return null;
    const url = reference.startsWith('//') ? 'https:' + reference : reference;
    if (!/^https:\/\//i.test(url) || !linkReference(url)) return null;
    this.hasRemoteResources = true;
    return new URL(url).href;
  }
  diagnose(cause: unknown, reference: string | null = null, base: string | null = null): void {
    this.signal.throwIfAborted();
    const code = cause instanceof Error && /^[A-Z][A-Z_]+$/.test(cause.message) ? cause.message
      : cause && typeof cause === 'object' && 'error' in cause && typeof cause.error === 'object' && cause.error && 'code' in cause.error
        && typeof cause.error.code === 'string' && /^[A-Z_]+$/.test(cause.error.code) ? cause.error.code : 'RESOURCE_UNAVAILABLE';
    this.report(code, reference, base);
  }
  async get(reference: string, base: string | null): Promise<HtmlResourceBytes> {
    this.signal.throwIfAborted();
    if (!relativeReference(reference)) htmlFailure(/^https?:|^\/\//i.test(reference) ? 'RESOURCE_REMOTE' : 'RESOURCE_FORBIDDEN');
    const key = `${base ?? ''}\n${reference}`;
    let task = this.cache.get(key);
    if (!task) {
      task = this.load(reference, base, this.signal).then(resource => {
        this.signal.throwIfAborted();
        if (!resource.resourceId || !Number.isSafeInteger(resource.sizeBytes) || resource.sizeBytes !== resource.bytes.byteLength) htmlFailure('RESOURCE_TYPE');
        this.reserve(resource.resourceId, resource.sizeBytes);
        const existing = this.canonical.get(resource.resourceId);
        if (existing && (existing.sizeBytes !== resource.sizeBytes || existing.mime !== resource.mime || existing.role !== resource.role)) htmlFailure('FILE_CHANGED');
        if (!existing) this.canonical.set(resource.resourceId, resource);
        return existing ?? resource;
      });
      this.cache.set(key, task);
    }
    return task;
  }
  private reserve(id: string, size: number): void {
    if (size > LIMITS.resourceBytes || size < 0 || !Number.isSafeInteger(size)) htmlFailure('RESOURCE_BUDGET');
    if (this.seen.has(id)) return;
    if (this.bytes + size > LIMITS.documentResourceBytes) htmlFailure('RESOURCE_BUDGET');
    this.seen.add(id); this.bytes += size;
  }
  async passive(reference: string, base: string | null, role: 'image' | 'font' | 'either' = 'either'): Promise<string> {
    try {
      let resource: HtmlResourceBytes;
      if (/^data:/i.test(reference)) {
        const parsed = decodePassiveData(reference);
        this.reserve(reference, parsed.bytes.length);
        resource = { resourceId: reference, sizeBytes: parsed.bytes.length, mime: parsed.mime,
          role: parsed.mime.startsWith('font/') ? 'font' : 'image', bytes: parsed.bytes.buffer };
      } else resource = await this.get(reference, base);
      if (role !== 'either' && resource.role !== role) htmlFailure('RESOURCE_TYPE');
      const mime = resource.mime;
      if (!(resource.role === 'font' && fontMimes.includes(mime) || resource.role === 'image' && imageMimes.includes(mime))) htmlFailure('RESOURCE_TYPE');
      let passive = this.passiveCache.get(resource.resourceId);
      if (!passive) {
        let bytes = new Uint8Array(resource.bytes); let nodes = 1;
        if (resource.role === 'font') validateFont(mime, bytes);
        else if (mime === 'image/svg+xml') { const safe = sanitizeSvg(bytes); bytes = safe.bytes; nodes = safe.nodes; }
        else parseDataImage(encodeData(mime, bytes)); // Signature and decoded size, including native-service results.
        passive = { url: encodeData(mime, bytes), nodes }; this.passiveCache.set(resource.resourceId, passive);
      }
      this.reserveInline(passive.url.length);
      this.addNodes(passive.nodes);
      return passive.url;
    } catch (cause) { this.diagnose(cause, reference, base); return ''; }
  }
}
