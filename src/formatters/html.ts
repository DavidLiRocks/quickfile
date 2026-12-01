import { parse, type DefaultTreeAdapterMap } from 'parse5';

type Node = DefaultTreeAdapterMap['node'];
/** Only alter whitespace inside opening tags; all text/raw text and all attributes remain byte exact. */
export function formatHtml(source: string): string {
  const errors: string[] = [];
  const document = parse(source, { sourceCodeLocationInfo: true, onParseError: error => { if (error.code !== 'missing-doctype') errors.push(error.code); } });
  if (errors.length) throw new SyntaxError(`HTML ${errors[0]}`);
  const edits: { from: number; to: number; text: string }[] = [];
  const rawTags = new Set(['pre', 'textarea', 'script', 'style', 'xmp', 'plaintext', 'listing']);
  function visit(node: Node, protectedTree = false) {
    if ('tagName' in node) {
      protectedTree ||= rawTags.has(node.tagName);
      const location = node.sourceCodeLocation?.startTag;
      if (!protectedTree && location) {
        const raw = source.slice(location.startOffset, location.endOffset);
        // Normalize only tag-internal separators; never touch quoted or unquoted attribute values.
        let result = '', quote = '', pending = false;
        for (const char of raw) {
          if (quote) { result += char; if (char === quote) quote = ''; continue; }
          if (char === '"' || char === "'") { if (pending) result += ' '; pending = false; quote = char; result += char; }
          else if (/[\t\r\n ]/.test(char)) pending = true;
          else { if (pending && char !== '>') result += ' '; pending = false; result += char; }
        }
        if (result !== raw) edits.push({ from: location.startOffset, to: location.endOffset, text: result });
      }
      if ('content' in node) visit(node.content, protectedTree);
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child, protectedTree);
  }
  visit(document);
  let output = source;
  for (const edit of edits.sort((a, b) => b.from - a.from)) output = output.slice(0, edit.from) + edit.text + output.slice(edit.to);
  // Structural and text model validation includes template content, comments, scripts and attribute order.
  const model = (text: string) => JSON.stringify(parse(text), (key, value) => key === 'parentNode' ? undefined : value);
  if (model(source) !== model(output)) throw new Error('UNSUPPORTED_STRUCTURE: HTML content model would change');
  return output;
}
