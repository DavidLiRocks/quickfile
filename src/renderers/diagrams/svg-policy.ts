import DOMPurify from 'dompurify';
import * as cssTree from 'css-tree';
function safeCss(source: string, declarations = false): string {
  try {
    const ast = cssTree.parse(source, { context:declarations ? 'declarationList' : 'stylesheet' });
    cssTree.walk(ast, {
      visit:'Atrule', enter(_node,item,list) { if(item && list) list.remove(item); },
    });
    cssTree.walk(ast, { visit:'Declaration', enter(node,item,list) {
      let unsafe = /^(?:animation|transition|behavior|-moz-binding)/i.test(node.property);
      cssTree.walk(node.value, child => {
        if (child.type === 'Raw' || (child.type === 'Url' && !/^#[\w:.-]+$/.test(child.value)) || (child.type === 'Function' && /^(?:expression|image-set|paint)$/i.test(child.name))) unsafe=true;
      });
      if(unsafe && item && list) list.remove(item);
    } });
    return cssTree.generate(ast);
  } catch { return ''; }
}
export function cleanSvg(raw: string): { svg: string; nodes: number } {
  if (new TextEncoder().encode(raw).length > 2 * 1024 * 1024) throw new Error('SVG_BYTE_LIMIT');
  let clean: string;
  try {
    clean = DOMPurify.sanitize(raw, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['foreignObject', 'script', 'a', 'animate', 'animateMotion', 'animateTransform', 'set', 'image'] });
  } finally {
    // The shared sanitizer's diagnostics otherwise retain removed DOM nodes.
    DOMPurify.removed.length = 0;
  }
  const doc = new DOMParser().parseFromString(clean, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement.localName !== 'svg') throw new Error('SVG_INVALID');
  const nodes = doc.querySelectorAll('*').length;
  if (nodes > 10000) throw new Error('SVG_NODE_LIMIT');
  for (const el of doc.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (a.name === 'style') { el.setAttribute('style',safeCss(a.value,true)); continue; }
      if (/^on/i.test(a.name) || (/(?:href|src)$/i.test(a.name) && !/^#[\w:.-]+$/.test(a.value)) || /(?:https?:|data:|javascript:|@import|expression\s*\()/i.test(a.value)) el.removeAttribute(a.name);
      else if (/url\s*\(/i.test(a.value) && !/^url\(\s*["']?#[\w:.-]+["']?\s*\)$/.test(a.value)) el.removeAttribute(a.name);
    }
    if (el.localName === 'style') el.textContent=safeCss(el.textContent ?? '');
  }
  if(!doc.querySelector('path,rect,circle,ellipse,line,polygon,polyline,text,use')) throw new Error('SVG_EMPTY');
  return { svg: new XMLSerializer().serializeToString(doc), nodes };
}
