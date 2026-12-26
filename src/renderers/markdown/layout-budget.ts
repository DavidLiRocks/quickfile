/** Browser text shaping is not bounded by DOM node count: a single wrapped text
 * node can monopolize the WebView. These are layout-complexity limits, separate
 * from the unchanged UTF-8 byte/line capacities. Check them only in the worker,
 * before any user text reaches live DOM. */
export const MARKDOWN_LAYOUT_LIMITS = Object.freeze({
  inlineUnits: 65_536,
  unbrokenInlineUnits: 8_192,
});

export interface MarkdownLayoutDetail { limit: number; actual: number }
export class MarkdownLayoutFailure extends Error {
  constructor(readonly detail: MarkdownLayoutDetail) { super('MARKDOWN_LAYOUT_LIMIT'); this.name = 'MarkdownLayoutFailure'; }
}
export function assertLayoutUnits(actual: number, limit: number): void {
  if (actual > limit) throw new MarkdownLayoutFailure({ limit, actual });
}
/** Whitespace, hyphens and slashes give the browser ordinary word-wrap breaks.
 * This applies to auto-wrapped preview units, never fenced/indented code. */
export function assertInlineLayout(text: string): void {
  assertLayoutUnits(text.length, MARKDOWN_LAYOUT_LIMITS.inlineUnits);
  // No unbroken run can exceed the UTF-16 length of the whole visible text.
  if (text.length <= MARKDOWN_LAYOUT_LIMITS.unbrokenInlineUnits) return;
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    run = /[\s\u200b\-/]/.test(text[i]!) ? 0 : run + 1;
    assertLayoutUnits(run, MARKDOWN_LAYOUT_LIMITS.unbrokenInlineUnits);
  }
}

/** The input is our URL-free passive serializer's output, not raw author HTML.
 * Inline formatting does not reset shaping work; block boundaries do. Pre text
 * uses no-wrap layout and is explicitly outside this auto-wrap budget. */
export function assertPassiveHTMLLayout(html: string, decodeEntity: (entity: string) => string): void {
  let pre = 0, text = '';
  const flush = () => { assertInlineLayout(text); text = ''; };
  for (const part of html.matchAll(/<[^>]*>|[^<]+/g)) {
    if (!part[0].startsWith('<')) {
      // Count the text that the DOM will display, not serializer escape syntax.
      // Decode each character reference once with the locked parser's decoder;
      // leave literal backslashes and double-encoded entity text untouched.
      if (!pre) text += part[0].replace(/&(?:[a-z][a-z\d]{1,31}|#(?:\d{1,8}|x[a-f\d]{1,8}));/gi, decodeEntity);
      continue;
    }
    const tag = /^<(\/?)([a-z][a-z\d]*)\b/i.exec(part[0]);
    if (!tag) continue;
    if (tag[2] === 'pre') { flush(); pre += tag[1] ? -1 : 1; pre = Math.max(0, pre); }
    else if (!pre && /^(?:p|div|h[1-6]|hr|br|blockquote|ul|ol|li|dl|dt|dd|table|tr|td|th|details|summary)$/.test(tag[2]!)) flush();
  }
  flush();
}
