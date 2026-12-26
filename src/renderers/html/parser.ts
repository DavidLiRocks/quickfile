import { parse, serializeOuter, defaultTreeAdapter as tree, html as htmlNames, type DefaultTreeAdapterTypes as P } from 'parse5';
import { LIMITS } from '../../domain/limits';
import { htmlFailure, linkReference, relativeReference, type HtmlDocument, type HtmlLink, type HtmlLocalScript, type ResourceLoader, type HtmlParseOptions } from './model';
import { HtmlResources, sanitizeSvgChildren } from './resources';
import { rewriteCss, sanitizeMediaCondition } from './css';
import { assertHtmlLayout } from './layout-budget';
import { htmlEventMarker, isHtmlEventAttribute } from './event-attributes';
import { sanitizeMathML } from './mathml';

type MutableOutline = { id: string; label: string; level: number; target: { kind: 'html'; anchorId: string }; children: MutableOutline[] };
const LABEL_LIMIT = 512;
const allowedTags = new Set(('html head body title style a abbr address article aside b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label legend li main mark nav ol optgroup option output p pre progress q rp rt ruby s samp section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr button fieldset form').split(' '));
const dropTags = new Set(['script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'template', 'base', 'meta', 'audio', 'video', 'source', 'track', 'canvas', 'annotation', 'annotation-xml']);
const safeAttrs = new Set(('id class title lang dir hidden role aria-label aria-labelledby aria-describedby aria-hidden width height alt colspan rowspan scope headers start reversed value type min max step for checked selected multiple size rows cols wrap open datetime cite align valign border cellpadding cellspacing color bgcolor face name').split(' '));
const blockTags = new Set(('p div section article main li pre blockquote table figure dd dt header footer').split(' '));
const formControls = new Set(['input', 'select', 'button', 'textarea', 'fieldset', 'option', 'optgroup']);
const shellScriptTypes = new Set(['', 'text/javascript', 'application/javascript', 'module']);
const scriptTypes = new Set([...shellScriptTypes, 'application/ecmascript', 'application/x-ecmascript', 'application/x-javascript',
  'text/ecmascript', 'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2', 'text/javascript1.3', 'text/javascript1.4',
  'text/javascript1.5', 'text/jscript', 'text/livescript', 'text/x-ecmascript', 'text/x-javascript']);
function attr(element: P.Element, name: string): string { return element.attrs.find(a => a.name === name)?.value ?? ''; }
function hasAttr(element: P.Element, name: string): boolean { return element.attrs.some(a => a.name === name); }
function put(element: P.Element, name: string, value: string): void { element.attrs.push({ name, value }); }
function text(element: P.Element): string {
  const output: string[] = []; const pending: P.ChildNode[] = [...element.childNodes].reverse();
  while (pending.length) { const node = pending.pop()!; if (node.nodeName === '#text') output.push((node as P.TextNode).value);
    else if ('childNodes' in node && !dropTags.has(node.nodeName)) pending.push(...node.childNodes.slice().reverse()); }
  return output.join('').replace(/\s+/g, ' ').trim().slice(0, LABEL_LIMIT);
}
function hash(value: string): string { let n = 2166136261; for (let i = 0; i < value.length; i++) n = Math.imul(n ^ value.charCodeAt(i), 16777619); return (n >>> 0).toString(36); }
function remove(parent: P.ParentNode, node: P.ChildNode): void { parent.childNodes.splice(parent.childNodes.indexOf(node), 1); }
// Empty templates are inert and valid in script positions, including the head and tables.
function markScript(parent: P.ParentNode, node: P.Element, name: 'data-qf-script' | 'data-qf-json', index: number): void {
  const marker = tree.createElement('template', htmlNames.NS.HTML, [{ name, value: String(index) }]) as P.Template;
  tree.setTemplateContent(marker, tree.createDocumentFragment());
  marker.parentNode = parent; parent.childNodes[parent.childNodes.indexOf(node)] = marker;
}

/** Entire function runs in a terminable worker. No user HTML is attached to a live DOM. */
export async function parseHtmlBytes(bytes: ArrayBuffer, load: ResourceLoader, signal: AbortSignal, options: HtmlParseOptions = {}): Promise<HtmlDocument> {
  signal.throwIfAborted();
  if (bytes.byteLength > LIMITS.htmlBytes) htmlFailure('FILE_TOO_LARGE');
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return htmlFailure('INVALID_UTF8'); }
  let lines = 1;
  for (let i = 0; i < source.length; i++) if (source[i] === '\n' || source[i] === '\r' && source[i + 1] !== '\n') {
    if (++lines > LIMITS.textLines) htmlFailure('LINE_LIMIT');
  }
  const document = parse(source);
  let nodeCount = 16; // Reserve the application CSP/default-style/bridge and empty-notice nodes.
  const count: Array<{ node: P.Node; depth: number }> = [{ node: document, depth: 0 }];
  while (count.length) {
    const { node, depth } = count.pop()!;
    if (++nodeCount > LIMITS.renderedNodes) htmlFailure('NODE_LIMIT');
    if (depth > 256) htmlFailure('HTML_DEPTH');
    if ('childNodes' in node) for (const child of node.childNodes) count.push({ node: child, depth: depth + 1 });
    if ('tagName' in node && node.tagName === 'template' && node.namespaceURI === htmlNames.NS.HTML) count.push({ node: (node as P.Template).content, depth: depth + 1 });
  }
  const resources = new HtmlResources(load, signal, nodeCount, options);
  const outlines: MutableOutline[] = [], outlineStack: MutableOutline[] = [];
  const anchors: string[] = [], originals = new Map<string, string>(), occurrences = new Map<string, number>();
  const links: HtmlLink[] = [], fragments: Array<{ id: string; fragment: string }> = [];
  let blockIndex = 0, styleIndex = 0;
  const html = document.childNodes.find((n): n is P.Element => 'tagName' in n && n.tagName === 'html')!;
  const head = html.childNodes.find((n): n is P.Element => 'tagName' in n && n.tagName === 'head');
  const titles = head?.childNodes.filter((n): n is P.Element => 'tagName' in n && n.tagName === 'title');
  const documentTitle = titles?.length === 1 ? text(titles[0]) : '';
  let titleHeading: P.Element['attrs'][number] | undefined;
  const body = html.childNodes.find((n): n is P.Element => 'tagName' in n && n.tagName === 'body')!;
  const scripts: HtmlLocalScript[] = [], inlineScripts: string[] = [];
  const jsonBlocks: { id: string; text: string }[] = [];
  const scan: Array<{ node: P.Node; retained: boolean }> = [{ node: html, retained: true }];
  let shell = true, shellScripts = 0;
  while (scan.length) {
    const { node, retained } = scan.pop()!;
    if ('tagName' in node && node.tagName === 'script') {
      const reference = attr(node, 'src').trim(), type = attr(node, 'type').trim().toLowerCase();
      if (retained && node.namespaceURI === htmlNames.NS.HTML && relativeReference(reference) && shellScriptTypes.has(type)) shellScripts++;
      else shell = false;
      continue;
    }
    const keepChildren = retained && (!('tagName' in node) || allowedTags.has(node.tagName) && node.namespaceURI === htmlNames.NS.HTML);
    if ('childNodes' in node) for (const child of node.childNodes) scan.push({ node: child, retained: keepChildren });
  }
  // Keep the existing empty-shell exception independent of explicit script authorization.
  const content: P.Node[] = [...body.childNodes];
  while (content.length) {
    const node = content.pop()!;
    if (node.nodeName === '#text' && (node as P.TextNode).value.trim()) shell = false;
    if ('tagName' in node && !dropTags.has(node.tagName)) {
      if (['img', 'svg', 'math', 'progress', 'canvas', 'input', 'video', 'audio'].includes(node.tagName)) shell = false;
      content.push(...node.childNodes);
    }
  }
  const localShell = options.allowLocalScripts === true && shell && shellScripts > 0;
  const allowScripts = options.allowScripts === true;
  let hasEventHandlers = false;
  const controls: { node: P.Element; disabled: boolean }[] = [];
  const work: Array<{ node: P.ChildNode; parent: P.ParentNode; body: boolean }> = [{ node: html, parent: document, body: false }];
  while (work.length) {
    signal.throwIfAborted();
    const { node, parent, body } = work.pop()!;
    if (!('tagName' in node)) { if (node.nodeName !== '#text') remove(parent, node); continue; }
    const tag = node.tagName; const inBody = body || tag === 'body';
    if (tag === 'script' && (localShell || allowScripts) && node.namespaceURI === htmlNames.NS.HTML) {
      const type = attr(node, 'type').trim().toLowerCase();
      const external = hasAttr(node, 'src');
      if (allowScripts && !external && type === 'application/json') {
        const id = attr(node, 'id');
        if (!id || id.length > 8192) { remove(parent, node); continue; }
        markScript(parent, node, 'data-qf-json', jsonBlocks.length);
        // The detached document serializes script text verbatim. Escape HTML parser
        // state transitions without changing the value read by JSON.parse.
        const text = rawText(node).replace(/<(?=!--|\/?script\b)/gi, '\\u003c');
        jsonBlocks.push({ id, text });
        continue;
      }
      const module = type === 'module';
      let reference = attr(node, 'src').trim();
      const remote = external && scriptTypes.has(type) && resources.remoteUrl(reference);
      if (!scriptTypes.has(type) || (external ? !remote && !relativeReference(reference) : !allowScripts)) {
        remove(parent, node); continue;
      }
      if (remote) reference = remote;
      if (!external) {
        reference = `__qf_inline_${inlineScripts.length}.js`;
        inlineScripts.push(rawText(node));
      }
      markScript(parent, node, 'data-qf-script', scripts.length);
      scripts.push({ reference, module,
        ...(remote && attr(node, 'integrity') ? { integrity: attr(node, 'integrity') } : {}),
        ...(remote && (hasAttr(node, 'crossorigin') || hasAttr(node, 'integrity')) ? { anonymous: true } : {}),
        ...(!module && external && (!allowScripts || hasAttr(node, 'defer')) ? { defer: true } : {}),
        ...(allowScripts && (external || module) && hasAttr(node, 'async') ? { async: true } : {}),
        ...(allowScripts && !module && hasAttr(node, 'nomodule') ? { noModule: true } : {}),
      });
      continue;
    }
    // A template's content lives in a separate fragment, outside the normal
    // child traversal. Only retain inert text (e.g. speaker notes).
    const textTemplate = allowScripts && tag === 'template' && node.namespaceURI === htmlNames.NS.HTML
      && (node as P.Template).content.childNodes.every(child => child.nodeName === '#text');
    if (dropTags.has(tag) && !textTemplate) { remove(parent, node); continue; }
    if (tag === 'math' && node.namespaceURI === htmlNames.NS.MATHML) {
      sanitizeMathML(node, signal);
      continue;
    }
    if (tag === 'svg') {
      if (allowScripts && node.namespaceURI === htmlNames.NS.SVG) {
        // Reports draw into the original SVG after load. Apply the same passive
        // shape allowlist as static images, retaining the root's layout and label.
        const inline = attr(node, 'style');
        const labels = node.attrs.filter(a => !a.namespace && !a.prefix && a.value.length <= 8192 &&
          (a.name === 'class' || a.name === 'role' || a.name.startsWith('aria-')));
        sanitizeSvgChildren({ childNodes: [node] });
        node.attrs.push(...labels);
        if (inline) {
          const style = await rewriteCss(inline, resources, null, 0, new Set(), true, `svg style[${++styleIndex}]`);
          if (style) put(node, 'style', style);
        }
        continue;
      }
      const url = await resources.passive(`data:image/svg+xml,${encodeURIComponent(serializeOuter(node))}`, null, 'image');
      const attributes = node.attrs.filter(a => !a.namespace && !a.prefix && safeAttrs.has(a.name) && a.value.length <= 8192);
      attributes.push({ name: 'data-qf-inline-svg', value: '' }, { name: 'alt', value: url ? attr(node, 'aria-label').slice(0, 8192) : '' });
      if (url) attributes.push({ name: 'src', value: url });
      const inline = attr(node, 'style');
      if (inline) { const style = await rewriteCss(inline, resources, null, 0, new Set(), true, `svg style[${++styleIndex}]`); if (style) attributes.push({ name: 'style', value: style }); }
      const image = tree.createElement('img', htmlNames.NS.HTML, attributes);
      image.parentNode = parent; parent.childNodes[parent.childNodes.indexOf(node)] = image; continue;
    }
    if (tag === 'link') {
      const reference = attr(node, 'href').trim();
      if (attr(node, 'rel').toLowerCase().split(/\s+/).includes('stylesheet') && reference) {
        const remote = resources.remoteUrl(reference);
        if (remote) {
          // The preview bridge activates these after local scripts have run.
          // A stalled font stylesheet must not block the whole report.
          const media = sanitizeMediaCondition(attr(node, 'media'), resources, reference);
          const integrity = attr(node, 'integrity'), anonymous = hasAttr(node, 'crossorigin');
          node.attrs = [{ name: 'rel', value: 'stylesheet' }, { name: 'data-qf-stylesheet', value: remote }];
          if (media) put(node, 'media', media);
          if (integrity) put(node, 'integrity', integrity);
          if (anonymous || integrity) put(node, 'crossorigin', 'anonymous');
          continue;
        }
        if (localShell) {
          if (relativeReference(reference)) node.attrs = [{ name: 'rel', value: 'stylesheet' }, { name: 'href', value: reference }];
          else { resources.report('RESOURCE_REMOTE', reference); remove(parent, node); }
          continue;
        }
        try {
          const resource = await resources.get(reference, null);
          if (resource.role !== 'style' || resource.mime !== 'text/css') htmlFailure('RESOURCE_TYPE');
          const css = await rewriteCss(new TextDecoder('utf-8', { fatal: true }).decode(resource.bytes), resources, resource.resourceId, 0, new Set([resource.resourceId]), false, reference);
          resources.addNodes(1);
          const media = sanitizeMediaCondition(attr(node, 'media'), resources, reference);
          const style = tree.createElement('style', htmlNames.NS.HTML, media ? [{ name: 'media', value: media }] : []); tree.insertText(style, css);
          style.parentNode = parent; parent.childNodes[parent.childNodes.indexOf(node)] = style;
        } catch (cause) { resources.diagnose(cause, reference); remove(parent, node); }
      } else remove(parent, node);
      continue;
    }
    if (node.namespaceURI !== htmlNames.NS.HTML || !(allowedTags.has(tag) || textTemplate || (allowScripts && tag === 'dialog'))) {
      remove(parent, node); continue;
    }
    const originalId = attr(node, 'id'), originalName = tag === 'a' ? attr(node, 'name') : '';
    const href = tag === 'a' ? attr(node, 'href').trim() : '';
    const imageReference = tag === 'img' ? attr(node, 'src').trim() : '';
    const inlineStyle = attr(node, 'style');
    const media = tag === 'style' ? sanitizeMediaCondition(attr(node, 'media'), resources) : null;
    if (formControls.has(tag)) {
      const filePicker = tag === 'input' && attr(node, 'type').toLowerCase() === 'file';
      controls.push({ node, disabled: filePicker || hasAttr(node, 'disabled') });
    }
    const handlers: [string, string][] = [];
    node.attrs = node.attrs.filter(a => {
      if (a.namespace || a.prefix || a.value.length > 8192) return false;
      if (allowScripts && isHtmlEventAttribute(a.name)) handlers.push([a.name, a.value]);
      // Keep bounded presentation metadata, reserving all bridge attributes.
      return safeAttrs.has(a.name) || (allowScripts && /^(?:data-(?!qf-)|aria-)[a-z0-9_-]+$/.test(a.name));
    });
    if (handlers.length) {
      hasEventHandlers = true;
      put(node, htmlEventMarker, JSON.stringify(handlers));
    }
    // "close" collides with Document.close. Mark only this dialog action,
    // without forwarding arbitrary IDs removed by the second sanitizer.
    if (allowScripts && tag === 'button' && parent.nodeName === 'dialog' && originalId === 'close') {
      put(node, 'data-qf-dialog-close', '');
    }
    if (inlineStyle) { const style = localShell ? inlineStyle : await rewriteCss(inlineStyle, resources, null, 0, new Set(), true, `${tag} style[${++styleIndex}]`); if (style) put(node, 'style', style); }
    if (tag === 'style') {
      if (media) put(node, 'media', media);
      const style = localShell ? rawText(node) : await rewriteCss(rawText(node), resources, null, 0, new Set(), false, `style[${++styleIndex}]`); node.childNodes = []; tree.insertText(node, style); continue;
    }
    if (tag === 'form') node.tagName = node.nodeName = 'div';
    if (tag === 'img') {
      const remote = resources.remoteUrl(imageReference);
      if (remote) put(node, 'data-qf-src', remote);
      else {
        const url = imageReference ? await resources.passive(imageReference, null, 'image') : '';
        if (url) put(node, 'src', url); else { put(node, 'data-qf-missing-image', ''); if (!attr(node, 'alt')) put(node, 'alt', ''); }
      }
    }
    const heading = inBody && /^h[1-6]$/.test(tag);
    // Only report headings may recover this ID, which collides with Document.title.
    if (allowScripts && heading && originalId === 'title') put(node, 'data-qf-heading-title', '');
    let anchorId: string | undefined;
    if (inBody && (heading || originalId || originalName || blockTags.has(tag))) {
      const label = heading ? text(node) : '';
      const basis = originalId || originalName || (heading ? label : '');
      const key = basis ? `qf-a-${hash(basis)}` : `qf-b-${++blockIndex}`;
      const occurrence = (occurrences.get(key) ?? 0) + 1; occurrences.set(key, occurrence);
      anchorId = `${key}-${occurrence}`; anchors.push(anchorId); put(node, 'data-qf-anchor', anchorId);
      if (originalId && !originals.has(originalId)) originals.set(originalId, anchorId);
      if (originalName && !originals.has(originalName)) originals.set(originalName, anchorId);
      if (heading && (!allowScripts || label)) {
        const level = Number(tag[1]);
        const marker = { name: 'data-qf-heading', value: '' };
        node.attrs.push(marker);
        // A lone H1 may just be the first chapter. Require independent title
        // metadata, and never infer a match from two truncated labels.
        if (!outlines.length && level === 1 && label && label.length < LABEL_LIMIT && label === documentTitle) titleHeading = marker;
        const item: MutableOutline = { id: anchorId, label, level, target: { kind: 'html', anchorId }, children: [] };
        while (outlineStack.length && outlineStack.at(-1)!.level >= level) outlineStack.pop();
        (outlineStack.at(-1)?.children ?? outlines).push(item); outlineStack.push(item);
      }
    }
    if (tag === 'a' && href) {
      const id = `qf-l-${links.length + fragments.length + 1}`; let registered = false;
      if (href.startsWith('#')) {
        let fragment = ''; try { fragment = decodeURIComponent(href.slice(1)); } catch { /* Missing target below. */ }
        fragments.push({ id, fragment }); registered = true;
      } else if (linkReference(href)) { links.push({ id, reference: href }); registered = true; }
      else { resources.report('LINK_FORBIDDEN', href); }
      if (registered) {
        put(node, 'data-qf-link', id); put(node, 'href', '#');
      }
    }
    // Keep dialog titles out of the reading outline.
    for (let i = node.childNodes.length - 1; i >= 0; i--) work.push({ node: node.childNodes[i], parent: node, body: inBody && tag !== 'dialog' });
  }
  // A cover slide still needs its heading for slide navigation. Only the
  // reading outline and its position marker start at the first real section.
  let outline = outlines;
  if (titleHeading && outlines.length === 1) {
    outline = outlines[0].children;
    titleHeading.value = 'title';
  }
  const interactive = allowScripts && (scripts.length > 0 || hasEventHandlers);
  for (const { node, disabled } of controls) {
    if (!interactive || disabled) put(node, 'disabled', '');
    if (!interactive) put(node, 'tabindex', '-1');
  }
  for (const { id, fragment } of fragments) {
    const target = fragment ? originals.get(fragment) : anchors[0];
    links.push({ id, ...(target ? { anchorId: target } : { missing: true }) });
  }
  assertHtmlLayout(document, signal);
  return { html: serializeOuter(html), ...(scripts.length ? { localScripts: scripts } : {}), ...(inlineScripts.length ? { inlineScripts } : {}),
    ...(jsonBlocks.length && interactive ? { jsonBlocks } : {}),
    ...(resources.hasRemoteResources ? { hasRemoteResources: true as const } : {}),
    ...(hasEventHandlers ? { hasEventHandlers: true as const } : {}), outline, links, anchors,
    diagnostics: [...resources.diagnostics], resourceDiagnostics: [...resources.resourceDiagnostics.values()], nodes: resources.nodes, resourceBytes: resources.bytes };
}
function rawText(element: P.Element): string { return element.childNodes.filter((n): n is P.TextNode => n.nodeName === '#text').map(n => n.value).join(''); }
