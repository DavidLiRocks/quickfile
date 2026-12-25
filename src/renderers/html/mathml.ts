import { html, type DefaultTreeAdapterTypes as P } from 'parse5';

const elements = new Set([
  'math', 'semantics', 'mrow', 'mi', 'mn', 'mo', 'ms', 'mtext', 'mspace', 'mstyle', 'merror', 'mpadded', 'mphantom',
  'mfrac', 'msqrt', 'mroot', 'mfenced', 'menclose', 'msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover',
  'mmultiscripts', 'mprescripts', 'mtable', 'mtr', 'mlabeledtr', 'mtd',
]);
const attributes = new Set([
  'id', 'class', 'dir', 'lang', 'role', 'aria-label', 'aria-labelledby', 'aria-describedby', 'aria-hidden',
  'display', 'displaystyle', 'mathvariant', 'mathsize', 'mathcolor', 'mathbackground', 'scriptlevel',
  'accent', 'accentunder', 'fence', 'stretchy', 'symmetric', 'separator', 'largeop', 'movablelimits',
  'minsize', 'maxsize', 'lspace', 'rspace', 'width', 'height', 'depth', 'voffset', 'linethickness', 'bevelled',
  'open', 'close', 'separators', 'notation', 'align', 'columnalign', 'columnspacing', 'columnlines', 'columnspan',
  'rowalign', 'rowspacing', 'rowlines', 'rowspan', 'frame',
]);

/** Keep only presentation MathML. Even in interactive reports, alternate annotations
 * and HTML inside text integration points must not enter the HTML processing path. */
export function sanitizeMathML(root: P.Element, signal: AbortSignal): void {
  const pending = [root];
  while (pending.length) {
    signal.throwIfAborted();
    const node = pending.pop()!;
    node.attrs = node.attrs.filter(a => !a.namespace && !a.prefix && a.value.length <= 8192 && attributes.has(a.name));
    node.childNodes = node.childNodes.filter(child => {
      if (!('tagName' in child)) return child.nodeName === '#text';
      if (child.namespaceURI !== html.NS.MATHML || !elements.has(child.tagName)) return false;
      pending.push(child);
      return true;
    });
  }
}
