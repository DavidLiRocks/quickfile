import { validateInput } from './contracts';

const actor = String.raw`[\p{L}\p{N}_][\p{L}\p{N}_.-]*`;
const note = new RegExp(String.raw`^\s*Note\s+(?:over\s+${actor}(?:\s*,\s*${actor})?|(?:left|right)\s+of\s+${actor})\s*:`, 'iu');
const message = new RegExp(String.raw`^\s*${actor}\s*(?:<<)?-{1,2}(?:>>?|x|\))\s*[+-]?\s*${actor}\s*:`, 'u');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CURVE_VALUES = new Set(['basis', 'linear', 'cardinal', 'stepBefore', 'stepAfter', 'monotoneX', 'monotoneY']);
const DIRECTION_VALUES = new Set(['TB', 'BT', 'LR', 'RL']);

type NumberRange = readonly [number, number];
type FieldRule =
  | { kind: 'number'; range: NumberRange }
  | { kind: 'boolean' }
  | { kind: 'enum'; values: ReadonlySet<string> };

const SECTION_RULES: Record<string, Record<string, FieldRule>> = {
  flowchart: {
    rankSpacing: { kind: 'number', range: [8, 400] },
    nodeSpacing: { kind: 'number', range: [8, 400] },
    diagramPadding: { kind: 'number', range: [0, 200] },
    padding: { kind: 'number', range: [0, 200] },
    wrappingWidth: { kind: 'number', range: [80, 2000] },
    curve: { kind: 'enum', values: CURVE_VALUES },
    useMaxWidth: { kind: 'boolean' },
  },
  sequence: {
    actorMargin: { kind: 'number', range: [0, 200] },
    boxMargin: { kind: 'number', range: [0, 200] },
    messageMargin: { kind: 'number', range: [0, 200] },
    diagramMarginX: { kind: 'number', range: [0, 200] },
    diagramMarginY: { kind: 'number', range: [0, 200] },
    width: { kind: 'number', range: [50, 1000] },
    height: { kind: 'number', range: [20, 400] },
    mirrorActors: { kind: 'boolean' },
    wrap: { kind: 'boolean' },
    useMaxWidth: { kind: 'boolean' },
  },
  state: {
    nodeSpacing: { kind: 'number', range: [8, 400] },
    rankSpacing: { kind: 'number', range: [8, 400] },
    padding: { kind: 'number', range: [0, 200] },
    useMaxWidth: { kind: 'boolean' },
  },
  er: {
    layoutDirection: { kind: 'enum', values: DIRECTION_VALUES },
    entityPadding: { kind: 'number', range: [0, 200] },
    minEntityWidth: { kind: 'number', range: [20, 500] },
    minEntityHeight: { kind: 'number', range: [20, 500] },
    useMaxWidth: { kind: 'boolean' },
  },
  gantt: {
    barHeight: { kind: 'number', range: [8, 100] },
    barGap: { kind: 'number', range: [0, 50] },
    topPadding: { kind: 'number', range: [0, 200] },
    leftPadding: { kind: 'number', range: [0, 300] },
    useMaxWidth: { kind: 'boolean' },
  },
  class: { useMaxWidth: { kind: 'boolean' } },
  c4: {
    diagramMarginX: { kind: 'number', range: [0, 200] },
    diagramMarginY: { kind: 'number', range: [0, 200] },
    useMaxWidth: { kind: 'boolean' },
  },
  architecture: { useMaxWidth: { kind: 'boolean' } },
};

export type MermaidPresentationConfig = Readonly<{
  look?: 'classic';
  flowchart?: Readonly<Record<string, unknown>>;
  sequence?: Readonly<Record<string, unknown>>;
  state?: Readonly<Record<string, unknown>>;
  er?: Readonly<Record<string, unknown>>;
  gantt?: Readonly<Record<string, unknown>>;
  class?: Readonly<Record<string, unknown>>;
  c4?: Readonly<Record<string, unknown>>;
  architecture?: Readonly<Record<string, unknown>>;
}>;

function rejectConfig(line: number, reason: string): never {
  throw new Error(`DIAGRAM_CONFIG_REJECTED: line ${line}: ${reason}`);
}

function rejectActive(line: number, reason: string): never {
  throw new Error(`DIAGRAM_ACTIVE_CONTENT: line ${line}: ${reason}`);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateField(rule: FieldRule, value: unknown, keyPath: string, line: number): unknown {
  if (rule.kind === 'boolean') {
    if (typeof value !== 'boolean') rejectConfig(line, `"${keyPath}" must be a boolean`);
    return value;
  }
  if (rule.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < rule.range[0] || value > rule.range[1]) {
      rejectConfig(line, `"${keyPath}" must be a finite number between ${rule.range[0]} and ${rule.range[1]}`);
    }
    return value;
  }
  if (typeof value !== 'string' || !rule.values.has(value)) {
    rejectConfig(line, `unsupported value for "${keyPath}"`);
  }
  return value;
}

function validateConfigObject(
  raw: unknown,
  defaultLine: number,
  target: Record<string, Record<string, unknown> | string>,
  lineLookup?: (keyPath: string) => number,
): void {
  const lineFor = (keyPath: string) => lineLookup?.(keyPath) ?? defaultLine;
  if (!isPlainRecord(raw)) rejectConfig(defaultLine, 'config must be a JSON/YAML object');
  for (const key of Object.getOwnPropertyNames(raw)) {
    const keyLine = lineFor(key);
    if (FORBIDDEN_KEYS.has(key)) rejectConfig(keyLine, `forbidden key "${key}"`);
    const value = raw[key];
    if (key === 'look') {
      if (value !== 'classic') rejectConfig(keyLine, 'unsupported value for "look"');
      target.look = 'classic';
      continue;
    }
    if (!Object.hasOwn(SECTION_RULES, key)) rejectConfig(keyLine, `unsupported config key "${key}"`);
    if (!isPlainRecord(value)) rejectConfig(keyLine, `"${key}" must be an object`);
    const sectionRules = SECTION_RULES[key];
    const sectionOut: Record<string, unknown> = isPlainRecord(target[key]) ? { ...(target[key] as Record<string, unknown>) } : {};
    for (const subKey of Object.getOwnPropertyNames(value)) {
      const subPath = `${key}.${subKey}`;
      const subLine = lineFor(subPath);
      if (FORBIDDEN_KEYS.has(subKey)) rejectConfig(subLine, `forbidden key "${subPath}"`);
      if (!Object.hasOwn(sectionRules, subKey)) rejectConfig(subLine, `unsupported config key "${subPath}"`);
      sectionOut[subKey] = validateField(sectionRules[subKey], value[subKey], subPath, subLine);
    }
    target[key] = sectionOut;
  }
}

function parseYamlScalar(raw: string, line: number): unknown {
  const trimmed = raw.trim();
  if (!trimmed) rejectConfig(line, 'empty config value');
  if (/^[&*!]/.test(trimmed)) rejectConfig(line, 'YAML anchors, aliases and tags are not allowed');
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith('"')) {
    try { return JSON.parse(trimmed); } catch { rejectConfig(line, 'invalid quoted string'); }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (/^[\w.-]+$/.test(trimmed)) return trimmed;
  rejectConfig(line, 'unsupported YAML scalar value');
}

function parseRestrictedYamlConfig(
  lines: string[],
  startIndex: number,
  endIndex: number,
): { root: Record<string, unknown>; keyLines: Map<string, number> } {
  const root: Record<string, unknown> = Object.create(null);
  const keyLines = new Map<string, number>();
  let currentSection: string | undefined;
  let baseIndent = -1;
  let sectionIndent = -1;

  for (let i = startIndex; i < endIndex; i++) {
    const raw = lines[i].replace(/\r$/, '');
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    if (trimmed.startsWith('- ')) rejectConfig(i + 1, 'YAML lists are not allowed in config');
    const match = trimmed.match(/^([A-Za-z0-9_$-]+)\s*:\s*(.*)$/);
    if (!match) rejectConfig(i + 1, 'invalid YAML config entry');
    const [, key, rest] = match;
    if (FORBIDDEN_KEYS.has(key)) rejectConfig(i + 1, `forbidden key "${key}"`);

    if (baseIndent < 0) baseIndent = indent;
    if (indent < baseIndent) rejectConfig(i + 1, 'invalid indentation in config');

    if (indent === baseIndent) {
      sectionIndent = -1;
      keyLines.set(key, i + 1);
      if (!rest) {
        currentSection = key;
        if (!Object.hasOwn(root, key)) root[key] = Object.create(null);
      } else {
        currentSection = undefined;
        root[key] = parseYamlScalar(rest, i + 1);
      }
      continue;
    }

    if (!currentSection) rejectConfig(i + 1, 'unexpected nested config key');
    if (sectionIndent < 0) sectionIndent = indent;
    if (indent !== sectionIndent || !rest) rejectConfig(i + 1, 'only 2-level scalar config is allowed');
    const section = root[currentSection] as Record<string, unknown>;
    keyLines.set(`${currentSection}.${key}`, i + 1);
    section[key] = parseYamlScalar(rest, i + 1);
  }
  return { root, keyLines };
}

// JSON.parse has already validated the directive. Track keys at the two allowed
// depths so identical field names in different sections keep their own lines.
function directiveKeyLines(raw: string, line: number): Map<string, number> {
  const positions = new Map<string, number>();
  let depth = 0, section = '';
  for (const token of raw.matchAll(/"(?:\\.|[^"\\])*"|[{}\n]/g)) {
    if (token[0] === '\n') line++;
    else if (token[0] === '{') depth++;
    else if (token[0] === '}') depth--;
    else if (depth <= 2 && /^\s*:/.test(raw.slice(token.index + token[0].length))) {
      const key: string = JSON.parse(token[0]);
      if (depth === 1) section = key;
      positions.set(depth === 1 ? key : `${section}.${key}`, line);
    }
  }
  return positions;
}

/** Extract and validate `%%{init: ...}%%` directives, replacing them with blank lines to preserve line numbers. */
function processDirectives(
  source: string,
  bodyStartLine: number,
  configTarget: Record<string, Record<string, unknown> | string>,
): string {
  const lines = source.split('\n');
  let i = bodyStartLine;
  while (i < lines.length) {
    const line = lines[i];
    const startCol = line.indexOf('%%{');
    if (startCol < 0) { i++; continue; }

    // Support both single-line and multi-line %%{...}%% directives.
    const startLine = i + 1;
    let endLineIdx = i;
    let endCol = line.indexOf('}%%', startCol + 3);
    while (endCol < 0 && endLineIdx + 1 < lines.length) {
      endLineIdx++;
      endCol = lines[endLineIdx].indexOf('}%%');
    }
    if (endCol < 0) rejectConfig(startLine, 'unclosed directive');

    const rawDirective = endLineIdx === i
      ? line.slice(startCol + 3, endCol)
      : [
          line.slice(startCol + 3),
          ...lines.slice(i + 1, endLineIdx),
          lines[endLineIdx].slice(0, endCol),
        ].join('\n');

    const initMatch = rawDirective.match(/^\s*init\s*:\s*([\s\S]*?)\s*$/);
    if (!initMatch) {
      const name = rawDirective.trim().split(/[\s:]/, 1)[0] || 'unknown';
      rejectConfig(startLine, `directive "%%{${name}}%%" is not allowed`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(initMatch[1]);
    } catch {
      rejectConfig(startLine, 'invalid JSON in %%{init:...}%%');
    }
    const keyLines = directiveKeyLines(rawDirective, startLine);
    validateConfigObject(parsed, startLine, configTarget, path => keyLines.get(path) ?? startLine);

    if (endLineIdx === i) {
      const cr = line.endsWith('\r') ? '\r' : '';
      const cleanLine = line.replace(/\r$/, '');
      lines[i] = cleanLine.slice(0, startCol) + cleanLine.slice(endCol + 3) + cr;
    } else {
      const prefix = line.slice(0, startCol);
      lines[i] = prefix + (line.endsWith('\r') ? '\r' : '');
      for (let k = i + 1; k < endLineIdx; k++) lines[k] = lines[k].endsWith('\r') ? '\r' : '';
      const suffix = lines[endLineIdx].replace(/\r$/, '').slice(endCol + 3);
      lines[endLineIdx] = suffix + (lines[endLineIdx].endsWith('\r') ? '\r' : '');
    }
    i = endLineIdx;
  }
  return lines.join('\n');
}

/** Mermaid sequence text has no JS-style quote/backslash escape for semicolons.
 * Only #\w+; is encoded by upstream before lexing and stays inside a text token.
 * Other diagram types (e.g. flowchart) support double-quoted strings containing `;`. */
function statements(line: string, respectQuotes = false): Array<{ text: string; offset: number }> {
  const result: Array<{ text: string; offset: number }> = [];
  let start = 0;
  let inDoubleQuote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (respectQuotes && c === '"' && line[i - 1] !== '\\') {
      inDoubleQuote = !inDoubleQuote;
      continue;
    }
    if (!inDoubleQuote && line.startsWith('%%', i)) {
      result.push({ text: line.slice(start, i), offset: start }); return result;
    }
    if (c === '#') {
      const entity = /^#\w+;/.exec(line.slice(i));
      if (entity) { i += entity[0].length - 1; continue; }
    }
    if (!inDoubleQuote && c === ';') { result.push({ text: line.slice(start, i), offset: start }); start = i + 1; }
  }
  result.push({ text: line.slice(start), offset: start }); return result;
}

const PASSIVE_BR_RE = /<br\s*\/?>/gi;
const COMPARISON_PAIR_RE = /([\p{L}\p{N}_]\s*)<([\w.]+(?:\s+(?:and|or)\s+|\s*(?:&&|\|\|)\s*)[\w.]+\s*)>(?=\s*[\p{L}\p{N}_])/giu;

function maskBreaks(chars: string[], text: string, baseOffset: number): void {
  for (const match of text.matchAll(PASSIVE_BR_RE)) {
    const offset = baseOffset + match.index;
    chars.fill(' ', offset, offset + match[0].length);
  }
}

type DiagramKind = 'unknown' | 'sequence' | 'br_slash' | 'timeline' | 'no_br';

const BR_SLASH_HEADERS = new Set([
  'flowchart', 'graph', 'stateDiagram', 'stateDiagram-v2', 'erDiagram',
  'mindmap', 'journey', 'C4Context', 'C4Container', 'C4Component',
  'C4Dynamic', 'C4Deployment', 'architecture-beta',
]);

function detectHeaderKind(trimmedStatement: string): DiagramKind {
  const keyword = /^([A-Za-z][A-Za-z0-9-]*)/.exec(trimmedStatement)?.[1];
  if (!keyword) return 'br_slash';
  if (keyword === 'sequenceDiagram') return 'sequence';
  if (keyword === 'timeline') return 'timeline';
  if (BR_SLASH_HEADERS.has(keyword)) return 'br_slash';
  if (keyword === 'classDiagram' || keyword === 'gantt' || keyword === 'pie' || keyword === 'gitGraph') return 'no_br';
  return 'br_slash';
}

function normalizeBreaksAndComparisons(text: string, kind: DiagramKind): string {
  return text.replace(/<br\s*\/?>|<(?=[a-zA-Z])/gi, (match, offset) => {
    // Mermaid protects #name; before lexing. A literal &lt; can split statements.
    if (match === '<') return text[offset - 1] === '<' ? match : '#lt;';
    if (kind === 'timeline') return '<br>';
    if (kind === 'no_br') return ' ';
    return match === '<br>' || match === '<br/>' || match === '<br />' ? match : '<br/>';
  });
}

/** Mask only passive br tokens in recognized diagram body text and return line-by-line views in a single pass. */
function passiveView(source: string): { masked: string; collapsed: string; normalized: string; kind: DiagramKind } {
  let type: DiagramKind = 'unknown', frontmatter = false;
  const lines = source.split('\n');
  const first = lines.findIndex(line => line.trim());

  const maskedLines: string[] = [];
  const collapsedLines: string[] = [];
  const normalizedLines: string[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    let line = lines[lineIndex];
    if (lineIndex === first && line.trim() === '---') {
      frontmatter = true;
      maskedLines.push(line); collapsedLines.push(line); normalizedLines.push(line);
      continue;
    }
    if (frontmatter) {
      if (line.trim() === '---') frontmatter = false;
      maskedLines.push(line); collapsedLines.push(line); normalizedLines.push(line);
      continue;
    }
    // A pair like a<b and c>d looks like one HTML tag. Only encode pairs
    // with operands and an explicit logical operator, never resource tags.
    line = line.replace(COMPARISON_PAIR_RE,
      (pair, left, middle) => UNCLOSED_DANGEROUS_TAG_RE.test(pair) || /<br\b/i.test(pair) ? pair : `${left}#lt;${middle}#gt;`);
    const chars = line.split('');
    const collapsedParts: string[] = [];
    const normalizedParts: string[] = [];
    let cursor = 0;

    for (const statement of statements(line, type !== 'sequence')) {
      const trimmed = statement.text.trim();
      if (!trimmed) continue;
      if (type === 'unknown') {
        type = detectHeaderKind(trimmed);
        if (!/^pie\s+(?:showData\s+)?title\s+/i.test(trimmed)) continue;
      }
      let brStart = -1;
      let brEnd = -1;
      if (type === 'sequence') {
        const header = note.exec(statement.text) ?? message.exec(statement.text);
        if (header) {
          brStart = statement.offset + header[0].length;
          brEnd = statement.offset + statement.text.length;
        }
      } else {
        brStart = statement.offset;
        brEnd = statement.offset + statement.text.length;
      }

      if (brStart >= 0 && brEnd > brStart) {
        const slice = line.slice(brStart, brEnd);
        maskBreaks(chars, slice, brStart);
        if (brStart > cursor) {
          const pre = line.slice(cursor, brStart);
          collapsedParts.push(pre);
          normalizedParts.push(pre);
        }
        collapsedParts.push(slice.replace(PASSIVE_BR_RE, ''));
        normalizedParts.push(normalizeBreaksAndComparisons(slice, type));
        cursor = brEnd;
      }
    }

    if (cursor < line.length) {
      const tail = line.slice(cursor);
      collapsedParts.push(tail);
      normalizedParts.push(tail);
    }

    maskedLines.push(chars.join(''));
    collapsedLines.push(collapsedParts.join(''));
    normalizedLines.push(normalizedParts.join(''));
  }

  return {
    masked: maskedLines.join('\n'),
    collapsed: collapsedLines.join('\n'),
    normalized: normalizedLines.join('\n'),
    kind: type,
  };
}

const CONNECTOR_RE = /<<--?>>|<(?:\|(?:--|\.\.)|[-=.]+[>ox]?)/g;
const STEREOTYPE_RE = /<<(?!(?:script|iframe|object|embed|svg|style|link|meta|base|img|foreignObject|applet|form|input|textarea|button|select|video|audio|source|track|canvas|math)\b)[a-zA-Z][a-zA-Z0-9_-]*>>/gi;
const HTML_TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9:-]*)(?:\s+[^<>]*)?\/?>|<!--|<!DOCTYPE|<\?/i;
const UNCLOSED_DANGEROUS_TAG_RE = /<(script|iframe|object|embed|svg|style|link|meta|base|img|foreignObject|applet|form|input|textarea|button|select|video|audio|source|track|canvas|math)\b/i;

function checkHtmlAndLinks(bodyWithoutDirectives: string, view: { masked: string; collapsed: string; kind: DiagramKind }): void {
  const { masked, collapsed, kind } = view;
  const maskedLines = masked.split('\n');
  const collapsedLines = collapsed.split('\n');

  let inFrontmatter = false;
  const first = maskedLines.findIndex(line => line.trim());

  for (let i = 0; i < maskedLines.length; i++) {
    const rawLine = maskedLines[i];
    if (i === first && rawLine.trim() === '---') { inFrontmatter = true; continue; }
    if (inFrontmatter) { if (rawLine.trim() === '---') inFrontmatter = false; continue; }

    const lineNum = i + 1;
    const line = rawLine.replace(CONNECTOR_RE, '').replace(STEREOTYPE_RE, '');
    const collapsedLine = collapsedLines[i].replace(CONNECTOR_RE, '').replace(STEREOTYPE_RE, '');

    const tagMatch = HTML_TAG_RE.exec(line) ?? HTML_TAG_RE.exec(collapsedLine);
    if (tagMatch) {
      const tagName = tagMatch[1] ? `<${tagMatch[1]}>` : tagMatch[0];
      rejectActive(lineNum, `disallowed HTML tag "${tagName}"`);
    }

    const dangerousMatch = UNCLOSED_DANGEROUS_TAG_RE.exec(line) ?? UNCLOSED_DANGEROUS_TAG_RE.exec(collapsedLine);
    if (dangerousMatch) {
      rejectActive(lineNum, `disallowed HTML tag "<${dangerousMatch[1]}>"`);
    }

    if (/!\[[^\]]*\]\s*\(/.test(line)) {
      rejectActive(lineNum, 'disallowed Markdown image syntax');
    }
    if (/\bicon\s*\(/i.test(line)) {
      rejectActive(lineNum, 'disallowed icon() call');
    }

    // Statement-level click check (ignores labels/prose like "Please click here" or "Save; click here").
    for (const stmt of statements(line, kind !== 'sequence')) {
      if (/^\s*click\s+/i.test(stmt.text)) {
        rejectActive(lineNum, 'disallowed click callback');
      }
    }
  }

  // Read quoted tokens whole: braces inside labels do not close the block,
  // and a quoted key followed by ':' is still a key.
  const tokens = /"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[\w-]+|\}/g;
  let start = bodyWithoutDirectives.indexOf('@{');
  while (start >= 0) {
    tokens.lastIndex = start + 2;
    let token;
    while ((token = tokens.exec(bodyWithoutDirectives)) && token[0] !== '}') {
      const key = token[0].replace(/^['"]|['"]$/g, '');
      if (/^(?:img|icon|image|href|callback)$/i.test(key) && /^\s*:/.test(bodyWithoutDirectives.slice(tokens.lastIndex))) {
        rejectActive(bodyWithoutDirectives.slice(0, token.index).split('\n').length, 'disallowed external image/icon attribute');
      }
    }
    if (!token) break;
    start = bodyWithoutDirectives.indexOf('@{', tokens.lastIndex);
  }
}

export function assertPassiveMermaid(source: string): void {
  prepareMermaidRender(source);
}

export interface PreparedMermaidSource {
  readonly source: string;
  /** 1-based map. Body columns remain identical for non-normalized lines; line count is always 1:1. */
  readonly originalLines: readonly number[];
  /** Mermaid's sequence parser removes frontmatter/comments and leading blanks. */
  readonly parserLines: readonly number[];
  /** Validated harmless presentation configuration extracted from frontmatter/init directives. */
  readonly config?: MermaidPresentationConfig;
}

function mappedSource(source: string, bodyStart = 0, config?: MermaidPresentationConfig): PreparedMermaidSource {
  const lines = source.split('\n'), kept: Array<{ text: string; line: number }> = [];
  for (let i = bodyStart; i < lines.length; i++) {
    if (/^\s*%%(?!\{)[^\n]+/.test(lines[i])) {
      while (kept.length && !kept.at(-1)!.text.trim()) kept.pop();
    } else kept.push({ text: lines[i], line: i + 1 });
  }
  while (kept.length && !kept[0].text.trim()) kept.shift();
  return {
    source,
    originalLines: lines.map((_, i) => i + 1),
    parserLines: kept.map(line => line.line),
    ...(config && Object.keys(config).length ? { config: config as MermaidPresentationConfig } : {}),
  };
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
  const configTarget: Record<string, Record<string, unknown> | string> = Object.create(null);
  let bodyStart = 0;

  if (first >= 0 && lines[first].trim() === '---') {
    let end = first + 1;
    while (end < lines.length && lines[end].trim() !== '---') end++;
    if (end === lines.length) rejectConfig(first + 1, 'unclosed frontmatter');

    let title: string | undefined;
    let configBlockSeen = false;
    let i = first + 1;
    while (i < end) {
      const line = lines[i].replace(/\r$/, '');
      if (!line.trim() || /^\s*#/.test(line)) {
        lines[i] = lines[i].endsWith('\r') ? '\r' : '';
        i++;
        continue;
      }
      if (/^config\s*:\s*$/.test(line)) {
        if (configBlockSeen) rejectConfig(i + 1, 'duplicate config block');
        configBlockSeen = true;
        const configStart = i + 1;
        let configEnd = configStart;
        while (configEnd < end) {
          const next = lines[configEnd].replace(/\r$/, '');
          if (!next.trim() || /^\s*#/.test(next) || /^\s/.test(next)) configEnd++;
          else break;
        }
        const { root: parsedConfig, keyLines } = parseRestrictedYamlConfig(lines, configStart, configEnd);
        validateConfigObject(parsedConfig, i + 1, configTarget, keyPath => keyLines.get(keyPath) ?? i + 1);
        for (let k = i; k < configEnd; k++) lines[k] = lines[k].endsWith('\r') ? '\r' : '';
        i = configEnd;
        continue;
      }

      const item = line.match(/^title:\s*(.*?)\s*$/);
      if (!item) {
        const key = line.split(':', 1)[0]?.trim() || 'unknown';
        rejectConfig(i + 1, `unsupported frontmatter key "${key}"`);
      }
      if (title !== undefined) rejectConfig(i + 1, 'duplicate title');
      let value: unknown = item[1];
      if (item[1].startsWith('"')) {
        try { value = JSON.parse(item[1]); } catch { rejectConfig(i + 1, 'invalid quoted title'); }
      } else if (item[1].startsWith("'") && item[1].endsWith("'") && item[1].length >= 2) {
        value = item[1].slice(1, -1).replaceAll("''", "'");
      }
      if (typeof value !== 'string' || value.length > 256 || /[<>\r\n]/.test(value)) {
        rejectConfig(i + 1, 'invalid title value');
      }
      title = value;
      lines[i] = `title: ${JSON.stringify(title)}${lines[i].endsWith('\r') ? '\r' : ''}`;
      i++;
    }
    // Mermaid requires the opening fence on line one. Move just that fence
    // into the leading whitespace so body and diagnostic line numbers stay put.
    if (first > 0) lines[first] = '';
    lines[0] = '---';
    lines[end] = '---';
    bodyStart = end + 1;
  }

  const withoutDirectives = processDirectives(lines.join('\n'), bodyStart, configTarget);
  if (!bodyStart && /^\s*---(?:\s|$)/.test(withoutDirectives)) {
    rejectConfig(first + 1, 'frontmatter must precede init directives');
  }
  const view = passiveView(withoutDirectives);
  checkHtmlAndLinks(withoutDirectives, view);
  return mappedSource(view.normalized, bodyStart, configTarget as MermaidPresentationConfig);
}

export function prepareMermaidSource(source: string): string {
  return prepareMermaidRender(source).source;
}
