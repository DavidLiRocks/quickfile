import * as css from 'css-tree';
import type { HtmlResources } from './resources';

const allowedRules = new Set(['import', 'media', 'supports', 'container', 'layer', 'font-face', 'keyframes', '-webkit-keyframes', 'starting-style', 'property', 'page']);
/** CSS AST, never regexp URL substitution. Each imported sheet retains its own resourceId. */
export async function rewriteCss(source: string, resources: HtmlResources, base: string | null = null,
  depth = 0, stack: ReadonlySet<string> = new Set(), inline = false, sourceReference: string | null = base ?? (inline ? '内联 style 属性' : '内联 style')): Promise<string> {
  try {
    resources.reserveCss(source.length);
    let invalid = false;
    const ast = css.parse(source, { context: inline ? 'declarationList' : 'stylesheet', positions: false,
      onParseError: () => { invalid = true; } });
    if (invalid) { resources.report('CSS_INVALID', sourceReference, base); return ''; }
    const imports: Array<{ node: css.Atrule; item: css.ListItem<css.CssNode>; list: css.List<css.CssNode> }> = [];
    const urls: css.Url[] = [];
    let nesting = 0;
    css.walk(ast, {
      enter(this: css.WalkContext, node: css.CssNode, item: css.ListItem<css.CssNode>, list: css.List<css.CssNode>) {
        if (++nesting > 256) throw new Error('CSS_DEPTH');
        if (node.type === 'Atrule') {
          node.name = css.ident.decode(node.name);
          if (!allowedRules.has(node.name.toLowerCase()) || inline) { if (item && list) list.remove(item); nesting--; return this.skip; }
          if (node.name.toLowerCase() === 'import') {
            if (item && list) imports.push({ node, item, list }); nesting--; return this.skip;
          }
        }
        if (node.type === 'Declaration') {
          const filteredReferences = new Set<string>();
          let unsafe = ['behavior', '-moz-binding'].includes(css.ident.decode(node.property).toLowerCase());
          css.walk(node.value, child => {
            if (child.type === 'Raw' || child.type === 'Function' && /^(?:url|expression|(?:-webkit-)?image-set|image|cross-fade|paint|element|src)$/i.test(css.ident.decode(child.name))) unsafe = true;
            if (child.type === 'Url') filteredReferences.add(child.value);
            if (child.type === 'Function' && /^(?:url|(?:-webkit-)?image-set|image|cross-fade|src)$/i.test(css.ident.decode(child.name))) {
              css.walk(child, value => { if (value.type === 'String') filteredReferences.add(value.value); });
            }
          });
          if (unsafe) {
            if (list && item) list.remove(item);
            if (filteredReferences.size) for (const reference of filteredReferences) resources.report(/^https?:|^\/\//i.test(reference) ? 'RESOURCE_REMOTE' : 'CSS_UNSUPPORTED', reference, base);
            else resources.report('CSS_UNSUPPORTED', sourceReference, base);
            nesting--; return this.skip;
          }
        }
        if (node.type === 'Raw') { if (item && list) list.remove(item); resources.report('CSS_INVALID', sourceReference, base); nesting--; return this.skip; }
        if (node.type === 'Url') urls.push(node);
      },
      leave() { nesting--; },
    });
    for (const url of urls) url.value = await resources.passive(url.value, base);
    for (const entry of imports) {
      const { node, list, item } = entry;
      let result = ''; let reference: string | null = null;
      try {
        const parts = node.prelude?.type === 'AtrulePrelude' ? node.prelude.children.toArray() : [];
        const first = parts.shift();
        if (!first || first.type !== 'Url' && first.type !== 'String') throw new Error('CSS_IMPORT_INVALID');
        reference = first.value;
        if (depth >= 8) throw new Error('CSS_IMPORT_DEPTH');
        const resource = await resources.get(reference, base);
        if (resource.role !== 'style' || resource.mime !== 'text/css') throw new Error('RESOURCE_TYPE');
        if (stack.has(resource.resourceId)) throw new Error('CSS_IMPORT_CYCLE');
        const next = new Set(stack); next.add(resource.resourceId);
        const text = new TextDecoder('utf-8', { fatal: true }).decode(resource.bytes);
        result = await rewriteCss(text, resources, resource.resourceId, depth + 1, next, false, reference);
        const qualifier = parts.map(part => css.generate(part)).join('');
        // Media queries are preserved. Layer/supports import syntax is rejected rather than reinterpreted.
        if (qualifier) {
          if (/^(?:layer|supports)(?:\W|$)/i.test(qualifier)) throw new Error('CSS_IMPORT_UNSUPPORTED');
          result = `@media ${qualifier}{${result}}`;
        }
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
