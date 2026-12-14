import { validateInput } from './contracts';

const actor = String.raw`[\p{L}\p{N}_][\p{L}\p{N}_.-]*`;
const note = new RegExp(String.raw`^\s*Note\s+(?:over\s+${actor}(?:\s*,\s*${actor})?|(?:left|right)\s+of\s+${actor})\s*:`, 'iu');
const message = new RegExp(String.raw`^\s*${actor}\s*(?:<<)?-{1,2}(?:>>?|x|\))\s*[+-]?\s*${actor}\s*:`, 'u');

/** Mermaid sequence text has no JS-style quote/backslash escape for semicolons.
 * Only #\w+; is encoded by upstream before lexing and stays inside a text token. */
function statements(line: string): Array<{ text: string; offset: number }> {
  const result: Array<{ text: string; offset: number }> = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (line.startsWith('%%', i)) {
      result.push({ text: line.slice(start, i), offset: start }); return result;
    }
    if (c === '#') {
      const entity = /^#\w+;/.exec(line.slice(i));
      if (entity) { i += entity[0].length - 1; continue; }
    }
    if (c === ';') { result.push({ text: line.slice(start, i), offset: start }); start = i + 1; }
  }
  result.push({ text: line.slice(start), offset: start }); return result;
}

function maskBreaks(chars: string[], text: string, baseOffset: number): void {
  for (const match of text.matchAll(/<br>|<br\/>|<br \/>/g)) {
    const offset = baseOffset + match.index;
    chars.fill(' ', offset, offset + match[0].length);
  }
}

/** Mask only exact br tokens in recognized passive text (sequence messages/notes
 * and flowchart/graph statements). Rendering keeps the original tokens: LF and
 * literal backslash-n are not equivalent in Mermaid 12. */
function passiveView(source: string): string {
  let type: 'unknown' | 'sequence' | 'flowchart' | 'other' = 'unknown', frontmatter = false;
  const lines = source.split('\n');
  const first = lines.findIndex(line => line.trim());
  return lines.map((line, lineIndex) => {
    if (lineIndex === first && line.trim() === '---') { frontmatter = true; return line; }
    if (frontmatter) { if (line.trim() === '---') frontmatter = false; return line; }
    const chars = line.split('');
    for (const statement of statements(line)) {
      const trimmed = statement.text.trim();
      if (!trimmed) continue;
      if (type === 'unknown') {
        type = trimmed === 'sequenceDiagram' ? 'sequence' : /^(?:flowchart|graph)\b/.test(trimmed) ? 'flowchart' : 'other';
        continue;
      }
      if (type === 'flowchart') { maskBreaks(chars, statement.text, statement.offset); continue; }
      if (type !== 'sequence') continue;
      const header = note.exec(statement.text) ?? message.exec(statement.text);
      if (!header) continue;
      maskBreaks(chars, statement.text.slice(header[0].length), statement.offset + header[0].length);
    }
    return chars.join('');
  }).join('\n');
}

// Only a scalar title crosses the document configuration boundary. All engine
// security, loaders, CSS, layout, themes and globals remain app-owned.
export function assertPassiveMermaid(source: string): void {
  validateInput(source);
  const withoutConnectors = passiveView(source).replace(/<<--?>>/g, '').replace(/<(?:\|(?:--|\.\.)|[-=.]+[>ox]?)/g, '');
  if (/%%\{|\bclick\s|<|!\[|\bicon\s*\(|\b(?:img|icon)\s*:/im.test(withoutConnectors)) throw new Error('DIAGRAM_ACTIVE_CONTENT');
}

export interface PreparedMermaidSource {
  readonly source: string;
  /** 1-based map. Body columns remain identical because br tokens are preserved. */
  readonly originalLines: readonly number[];
  /** Mermaid's sequence parser removes frontmatter/comments and leading blanks. */
  readonly parserLines: readonly number[];
}
function mappedSource(source: string, bodyStart = 0): PreparedMermaidSource {
  const lines = source.split('\n'), kept: Array<{ text: string; line: number }> = [];
  for (let i = bodyStart; i < lines.length; i++) {
    if (/^\s*%%(?!\{)[^\n]+/.test(lines[i])) {
      while (kept.length && !kept.at(-1)!.text.trim()) kept.pop();
    } else kept.push({ text: lines[i], line: i + 1 });
  }
  while (kept.length && !kept[0].text.trim()) kept.shift();
  return { source, originalLines: lines.map((_, i) => i + 1),
    parserLines: /^\s*sequenceDiagram(?:\s|;|$)/.test(kept[0]?.text ?? '') ? kept.map(line => line.line) : [] };
}
export function mermaidErrorMessage(error: unknown, prepared: PreparedMermaidSource): string {
  const message = error instanceof Error ? error.message : String(error);
  const match = /(?:Parse|Lexical) error on line (\d+)/.exec(message);
  if (!match || !prepared.parserLines.length) return message;
  const line = Number(match[1]);
  const original = prepared.parserLines[line - 1] ?? prepared.originalLines.length;
  return message.replace(match[0], match[0].replace(match[1], String(original))) + `\n原图第 ${original} 行（保留原始源码）`;
}
export function prepareMermaidRender(source: string): PreparedMermaidSource {
  validateInput(source);
  const lines = source.split('\n');
  const first = lines.findIndex(line => line.trim());
  if (first < 0 || lines[first].trim() !== '---') return mappedSource(source);
  let end = first + 1;
  while (end < lines.length && lines[end].trim() !== '---') end++;
  if (end === lines.length) throw new Error('DIAGRAM_CONFIG_REJECTED');
  let title: string | undefined;
  for (let i = first + 1; i < end; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.trim() || /^\s*#/.test(line)) { lines[i] = lines[i].endsWith('\r') ? '\r' : ''; continue; }
    const item = line.match(/^title:\s*(.*?)\s*$/);
    if (!item || title !== undefined) throw new Error('DIAGRAM_CONFIG_REJECTED');
    let value: unknown = item[1];
    if (item[1].startsWith('"')) { try { value = JSON.parse(item[1]); } catch { throw new Error('DIAGRAM_CONFIG_REJECTED'); } }
    else if (item[1].startsWith("'") && item[1].endsWith("'")) value = item[1].slice(1, -1).replaceAll("''", "'");
    if (typeof value !== 'string' || value.length > 256 || /[<>\r\n]/.test(value)) throw new Error('DIAGRAM_CONFIG_REJECTED');
    title = value;
    lines[i] = `title: ${JSON.stringify(title)}${lines[i].endsWith('\r') ? '\r' : ''}`;
  }
  const prepared = lines.join('\n');
  assertPassiveMermaid(prepared);
  return mappedSource(prepared, end + 1);
}
export function prepareMermaidSource(source: string): string { return prepareMermaidRender(source).source; }
