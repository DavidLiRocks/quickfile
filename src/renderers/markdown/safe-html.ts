/** DOM-free, fail-closed serializer for user HTML. No input tag/attribute is copied verbatim.
 * This deliberately supports a passive HTML subset; DOMPurify is the second boundary.
 */
const passive = new Set('p div span br hr h1 h2 h3 h4 h5 h6 strong b em i s del sub sup blockquote pre code ul ol li dl dt dd table thead tbody tfoot tr th td caption details summary a img'.split(' '));
const voidTags = new Set(['br', 'hr', 'img']);
const discard = new Set('script style iframe object embed svg math template noscript xmp plaintext textarea title head video audio picture source link meta base form input button select'.split(' '));
export function escapeHTML(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
export function passiveHTML(input: string, decode: (s: string) => string, reference: (kind: 'link' | 'image', url: string, label: string) => string): string {
  let result = ''; let pos = 0;
  while (pos < input.length) {
    if (input.startsWith('<!--', pos)) { const end = input.indexOf('-->', pos + 4); pos = end < 0 ? input.length : end + 3; continue; }
    if (input[pos] !== '<') {
      const end = input.indexOf('<', pos); const next = end < 0 ? input.length : end;
      result += escapeHTML(decode(input.slice(pos, next))); pos = next; continue;
    }
    let end = pos + 1; let quote = '';
    for (; end < input.length; end++) {
      const c = input[end]!;
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (end === input.length) { result += '&lt;'; pos++; continue; }
    const tag = input.slice(pos + 1, end); pos = end + 1;
    const match = /^\s*(\/?)\s*([a-z][\w:-]*)(?=[\s/]|$)/i.exec(tag);
    if (!match) { result += escapeHTML(`<${tag}>`); continue; }
    const name = match[2]!.toLowerCase(); const closing = !!match[1];
    if (discard.has(name)) {
      // Inline script tokens are split by markdown-it; raw text is harmless when escaped.
      if (!closing && !['input', 'link', 'meta', 'base', 'source', 'embed'].includes(name)) {
        const close = new RegExp(`</${name}\\s*>`, 'ig'); close.lastIndex = pos;
        const found = close.exec(input); if (found) pos = close.lastIndex;
      }
      continue;
    }
    if (!passive.has(name)) continue;
    if (closing) { if (!voidTags.has(name)) result += `</${name}>`; continue; }
    const attrs = new Map<string, string>();
    const attr = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    attr.lastIndex = match[0].length;
    for (let a = attr.exec(tag); a; a = attr.exec(tag)) attrs.set(a[1]!.toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ''));
    let safeAttrs = '';
    if (name === 'img' || name === 'a') {
      const url = attrs.get(name === 'img' ? 'src' : 'href');
      if (url !== undefined) safeAttrs += ` data-qf-resource="${reference(name === 'img' ? 'image' : 'link', url, attrs.get('alt') ?? '')}"`;
    }
    for (const key of ['title', ...(name === 'img' ? ['alt'] : [])]) {
      if (attrs.has(key)) safeAttrs += ` ${key}="${escapeHTML(attrs.get(key)!)}"`;
    }
    if (name === 'td' || name === 'th') for (const key of ['colspan', 'rowspan']) {
      const n = attrs.get(key); if (n && /^\d{1,3}$/.test(n)) safeAttrs += ` ${key}="${n}"`;
    }
    result += `<${name}${safeAttrs}>`;
  }
  return result;
}
