/** Strict token parser: numeric lexemes and duplicate keys never pass through JS Number/Object. */
export function formatJson(source: string): string {
  let offset = 0;
  const whitespace = () => { while (/[\x20\t\r\n]/.test(source[offset] ?? '\0')) offset++; };
  const fail = (): never => { throw new SyntaxError(`JSON syntax at offset ${offset}`); };
  function string(): string {
    const start = offset++;
    while (offset < source.length) {
      const c = source[offset++];
      if (c === '"') {
        const token = source.slice(start, offset);
        JSON.parse(token); // Only a string token, never a number or object.
        return token;
      }
      if (c === '\\') offset++;
    }
    return fail();
  }
  function value(depth: number): string {
    if (depth > 256) throw new Error('UNSUPPORTED_STRUCTURE: JSON nesting exceeds 256');
    whitespace();
    const c = source[offset];
    if (c === '"') return string();
    if (c === '{' || c === '[') {
      offset++;
      const end = c === '{' ? '}' : ']';
      whitespace();
      if (source[offset] === end) { offset++; return c + end; }
      const items: string[] = [];
      while (true) {
        whitespace();
        let prefix = '';
        if (c === '{') { if (source[offset] !== '"') fail(); prefix = string(); whitespace(); if (source[offset++] !== ':') fail(); prefix += ': '; }
        items.push('  '.repeat(depth + 1) + prefix + value(depth + 1));
        whitespace();
        const next = source[offset++];
        if (next === end) break;
        if (next !== ',') fail();
      }
      return `${c}\n${items.join(',\n')}\n${'  '.repeat(depth)}${end}`;
    }
    const match = /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(source.slice(offset));
    if (!match) return fail();
    offset += match[0].length; return match[0];
  }
  const output = value(0); whitespace(); if (offset !== source.length) fail();
  return output + '\n';
}
