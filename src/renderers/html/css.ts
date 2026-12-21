import * as css from 'css-tree';
import type { HtmlResources } from './resources';

const allowedRules = new Set(['import', 'media', 'supports', 'container', 'layer', 'font-face', 'keyframes', '-webkit-keyframes', 'starting-style', 'property', 'page']);
const unsafeFunctions = /^(?:url|expression|(?:-webkit-)?image-set|image|cross-fade|paint|element|src)$/i;
/** Bound parser recursion before building/walking an AST. Strings/comments are
 * single tokenizer tokens, so literal brackets cannot consume the depth budget. */
function assertCssDepth(source: string): void {
  let depth = 0;
  const t = css.tokenTypes;
  css.tokenize(source, type => {
    if ([t.Function, t.LeftParenthesis, t.LeftSquareBracket, t.LeftCurlyBracket].includes(type) && ++depth > 256) throw new Error('CSS_DEPTH');
    if ([t.RightParenthesis, t.RightSquareBracket, t.RightCurlyBracket].includes(type)) depth = Math.max(0, depth - 1);
  });
}
/** CSS AST, never regexp URL substitution. Each imported sheet retains its own resourceId. */
export async function rewriteCss(source: string, resources: HtmlResources, base: string | null = null,
  depth = 0, stack: ReadonlySet<string> = new Set(), inline = false, sourceReference: string | null = base ?? (inline ? '内联 style 属性' : '内联 style')): Promise<string> {
  try {
    resources.reserveCss(source.length);
    assertCssDepth(source);
    // Recoverable failures become Raw nodes. Reject that declaration/rule below,
    // rather than discarding unrelated author styles on the first unsupported value.
    const ast = css.parse(source, { context: inline ? 'declarationList' : 'stylesheet', positions: true,
      parseCustomProperty: true, onParseError: () => {} });
    const imports: Array<{ node: css.Atrule; item: css.ListItem<css.CssNode>; list: css.List<css.CssNode> }> = [];
    const declarations: Array<{ node: css.Declaration; item: css.ListItem<css.CssNode>; list: css.List<css.CssNode>; urls: css.Url[] }> = [];
    let nesting = 0;
    css.walk(ast, {
      enter(this: css.WalkContext, node: css.CssNode, item: css.ListItem<css.CssNode>, list: css.List<css.CssNode>) {
        if (++nesting > 256) throw new Error('CSS_DEPTH');
        if (!resources.options.allowScripts && node.type === 'TypeSelector' && css.ident.decode(node.name).toLowerCase() === 'svg' && item && list) {
          // Inline SVG is published as an inert image. Keep author root layout
          // selectors (including responsive min-width), without matching photos
          // or increasing selector specificity. :where is supported on Safari 16.
          const selector = css.parse('img:where([data-qf-inline-svg])', { context: 'selector' });
          if (selector.type === 'Selector') list.replace(item, selector.children);
          nesting--; return this.skip;
        }
        if ((node.type === 'Rule' || node.type === 'Atrule') && node.prelude) {
          let raw = false, unsupported = false;
          const isImport = node.type === 'Atrule' && css.ident.decode(node.name).toLowerCase() === 'import';
          css.walk(node.prelude, child => {
            if (child.type === 'Raw') raw = true;
            // A supports-feature Declaration has no owning declaration list.
            // Reject loading/active conditions locally rather than letting a
            // detached value bypass the async declaration resource checks.
            if (!isImport && (child.type === 'Url' || child.type === 'Function' && unsafeFunctions.test(css.ident.decode(child.name))
              || child.type === 'Declaration' && ['behavior', '-moz-binding'].includes(css.ident.decode(child.property).toLowerCase()))) unsupported = true;
          });
          if (raw || unsupported) {
            if (item && list) list.remove(item);
            resources.report(raw ? 'CSS_INVALID' : 'CSS_UNSUPPORTED', sourceReference, base);
            nesting--; return this.skip;
          }
        }
        if (node.type === 'Atrule') {
          node.name = css.ident.decode(node.name);
          if (!allowedRules.has(node.name.toLowerCase()) || inline) { if (item && list) list.remove(item); nesting--; return this.skip; }
          if (node.name.toLowerCase() === 'import') {
            if (item && list) imports.push({ node, item, list }); nesting--; return this.skip;
          }
        }
        if (node.type === 'Declaration') {
          const filteredReferences = new Set<string>();
          const urls: css.Url[] = [];
          let unsafe = ['behavior', '-moz-binding'].includes(css.ident.decode(node.property).toLowerCase());
          let raw = false;
          css.walk(node.value, child => {
            if (child.type === 'Raw') { unsafe = true; raw = true; }
            if (child.type === 'Function' && unsafeFunctions.test(css.ident.decode(child.name))) unsafe = true;
            if (child.type === 'Url') { filteredReferences.add(child.value); urls.push(child); }
            if (child.type === 'Function' && /^(?:url|(?:-webkit-)?image-set|image|cross-fade|src)$/i.test(css.ident.decode(child.name))) {
              css.walk(child, value => { if (value.type === 'String') filteredReferences.add(value.value); });
            }
          });
          if (unsafe) {
            if (list && item) list.remove(item);
            if (filteredReferences.size) for (const reference of filteredReferences) resources.report(/^https?:|^\/\//i.test(reference) ? 'RESOURCE_REMOTE' : 'CSS_UNSUPPORTED', reference, base);
            else resources.report(raw ? 'CSS_INVALID' : 'CSS_UNSUPPORTED', `${sourceReference ?? 'style'} · ${node.property} (${node.loc?.start.line ?? 1}:${node.loc?.start.column ?? 1})`, base);
            nesting--; return this.skip;
          }
          if (item && list) declarations.push({ node, item, list, urls });
          nesting--; return this.skip;
        }
        if (node.type === 'Raw') { if (item && list) list.remove(item); resources.report('CSS_INVALID', sourceReference, base); nesting--; return this.skip; }
        // Loading surfaces outside declarations (except imports handled below)
        // cannot be meaningfully rewritten as a passive style value.
        if (node.type === 'Url') { if (item && list) list.remove(item); resources.report('CSS_UNSUPPORTED', sourceReference, base); nesting--; return this.skip; }
      },
      leave() { nesting--; },
    });
    for (const declaration of declarations) {
      let rejected = false;
      for (const url of declaration.urls) {
        const value = resources.remoteUrl(url.value) ?? await resources.passive(url.value, base);
        if (!value) rejected = true;
        else url.value = value;
      }
      // url() is not an inert replacement for an unauthorized URL. Remove the
      // entire affected declaration; leave cascade/fallback semantics to CSS.
      if (rejected) declaration.list.remove(declaration.item);
    }
    for (const entry of imports) {
      const { node, list, item } = entry;
      let result = ''; let reference: string | null = null;
      try {
        const parts = node.prelude?.type === 'AtrulePrelude' ? node.prelude.children.toArray() : [];
        const first = parts.shift();
        if (!first || first.type !== 'Url' && first.type !== 'String') throw new Error('CSS_IMPORT_INVALID');
        reference = first.value;
        const qualifier = parts.map(part => css.generate(part)).join('');
        // Validate applicability before reading. Do not reinterpret layer/supports.
        if (qualifier && /^(?:layer|supports)(?:\W|$)/i.test(qualifier)) throw new Error('CSS_IMPORT_UNSUPPORTED');
        const media = qualifier ? sanitizeMediaCondition(qualifier, resources, reference) : null;
        if (media === 'not all') throw new Error('CSS_IMPORT_INVALID');
        const remote = resources.remoteUrl(reference);
        if (remote) { first.value = remote; continue; }
        if (depth >= 8) throw new Error('CSS_IMPORT_DEPTH');
        const resource = await resources.get(reference, base);
        if (resource.role !== 'style' || resource.mime !== 'text/css') throw new Error('RESOURCE_TYPE');
        if (stack.has(resource.resourceId)) throw new Error('CSS_IMPORT_CYCLE');
        const next = new Set(stack); next.add(resource.resourceId);
        const text = new TextDecoder('utf-8', { fatal: true }).decode(resource.bytes);
        result = await rewriteCss(text, resources, resource.resourceId, depth + 1, next, false, reference);
        if (media) result = `@media ${media}{${result}}`;
      } catch (cause) { resources.diagnose(cause, reference, base); result = ''; }
      const sheet = css.parse(result);
      if (sheet.type === 'StyleSheet') list.replace(item, sheet.children);
    }
    return css.generate(ast).replace(/</g, '\\3c ');
  } catch (cause) { resources.diagnose(cause, sourceReference, base); return ''; }
}

/** Preserve HTML media applicability; invalid conditions stay disabled instead of
 * becoming unconditional. CSS parsing also prevents arbitrary attribute text. */
export function sanitizeMediaCondition(value: string, resources: HtmlResources, reference: string | null = null): string | null {
  if (!value.trim()) return null;
  try {
    if (value.length > 8192) throw new Error('CSS_MEDIA_INVALID');
    let invalid = false;
    const ast = css.parse(value, { context: 'mediaQueryList', onParseError: () => { invalid = true; } });
    css.walk(ast, node => { if (node.type === 'Raw' || node.type === 'Url' || node.type === 'Atrule') invalid = true; });
    if (invalid || ast.type !== 'MediaQueryList' || ast.children.isEmpty) throw new Error('CSS_MEDIA_INVALID');
    return css.generate(ast);
  } catch { resources.report('CSS_MEDIA_INVALID', reference ?? '内联 style media'); return 'not all'; }
}
