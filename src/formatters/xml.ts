import { SaxesParser } from 'saxes';

interface XmlNode { kind: 'element' | 'raw' | 'text' | 'cdata'; raw: string; close: string; children: XmlNode[]; preserve: boolean }
/** Saxes validates syntax; raw slices preserve entities, quote style, attribute order and mixed subtrees. */
export function formatXml(source: string): string {
  const parser = new SaxesParser({ xmlns: true });
  // Opening-tag events and raw opening-tag slices have the same document order.
  // Attribute values here are parsed (including entity references), never searched as raw text.
  const spaces: (string | undefined)[] = [];
  parser.on('opentag', tag => { spaces.push(tag.attributes['xml:space']?.value); });
  parser.on('doctype', () => { throw new Error('UNSUPPORTED_STRUCTURE: XML DTD is disabled'); });
  parser.write(source).close(); // No external entity resolver, filesystem or fetch.
  const root: XmlNode = { kind: 'element', raw: '', close: '', children: [], preserve: false };
  const stack = [root];
  let offset = 0, elementIndex = 0;
  while (offset < source.length) {
    const start = offset;
    let kind: XmlNode['kind'] = 'raw';
    if (source.startsWith('<!--', offset)) offset = source.indexOf('-->', offset) + 3;
    else if (source.startsWith('<![CDATA[', offset)) { offset = source.indexOf(']]>', offset) + 3; kind = 'cdata'; }
    else if (source.startsWith('<?', offset)) offset = source.indexOf('?>', offset) + 2;
    else if (source[offset] === '<') {
      let quote = '';
      while (++offset < source.length) {
        const c = source[offset];
        if (quote) { if (c === quote) quote = ''; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '>') { offset++; break; }
      }
      const raw = source.slice(start, offset);
      if (raw.startsWith('</')) { stack.pop()!.close = raw; continue; }
      const parent = stack.at(-1)!;
      const space = spaces[elementIndex++];
      const node: XmlNode = { kind: 'element', raw, close: '', children: [], preserve: space === 'preserve' || space !== 'default' && parent.preserve };
      parent.children.push(node);
      if (!raw.endsWith('/>')) { if (stack.length > 256) throw new Error('UNSUPPORTED_STRUCTURE: XML nesting exceeds 256'); stack.push(node); }
      continue;
    } else { const end = source.indexOf('<', offset); offset = end < 0 ? source.length : end; kind = 'text'; }
    if (offset <= start) throw new SyntaxError('XML token error');
    stack.at(-1)!.children.push({ kind, raw: source.slice(start, offset), close: '', children: [], preserve: false });
  }
  function original(node: XmlNode): string { return node.raw + node.children.map(original).join('') + node.close; }
  function render(node: XmlNode, depth: number): string {
    if (node.kind !== 'element') return original(node);
    // Keep this element's own text verbatim, while allowing descendants to reset to default.
    if (node.preserve) return node.raw + node.children.map(c => render(c, depth + 1)).join('') + node.close;
    const mixed = node.children.some(c => c.kind === 'cdata' || c.kind === 'text' && c.raw.length > 0 && (c.raw.trim().length > 0 || !/[\r\n]/.test(c.raw)));
    if (mixed || !node.children.some(c => c.kind === 'element')) return original(node);
    const children = node.children.filter(c => c.kind !== 'text' || c.raw.trim());
    const body = children.map(c => '  '.repeat(depth + 1) + render(c, depth + 1)).join('\n');
    return node === root ? children.map(c => render(c, 0)).join('\n') : node.raw + '\n' + body + '\n' + '  '.repeat(depth) + node.close;
  }
  return render(root, -1).replace(/\n*$/, '\n');
}
