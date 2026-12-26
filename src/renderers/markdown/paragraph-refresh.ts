import type { ParsedMarkdown } from './model';

// The two models have both passed the full parser. An exact chunk comparison
// covers inline markup, reference definitions and duplicate block numbering.
// Only fragment links are local to the retained DOM. Never transfer image,
// diagram, math or native link state between runs.
function changedParagraph(before: ParsedMarkdown, after: ParsedMarkdown): number | undefined {
  const n = after.chunks.length;
  if (before.chunks.length !== n || before.blocks.length !== n || after.blocks.length !== n
    || before.diagrams.length || after.diagrams.length || before.math?.length || after.math?.length
    || before.resources.length !== after.resources.length) return;
  for (const [i, ref] of after.resources.entries()) {
    const old = before.resources[i];
    if (ref.kind !== 'link' || !ref.destination.startsWith('#') || old.kind !== ref.kind
      || old.id !== ref.id || old.destination !== ref.destination || old.label !== ref.label) return;
  }
  let index: number | undefined;
  for (let i = 0; i < n; ++i) {
    if (before.blocks[i].kind === 'html' || after.blocks[i].kind === 'html') return;
    if (before.chunks[i] === after.chunks[i]) continue;
    if (index !== undefined || before.blocks[i].kind !== 'paragraph' || after.blocks[i].kind !== 'paragraph') return;
    index = i;
  }
  return index;
}

// Keep exactly the same node budget as a complete mount. A structured or
// oversized change goes through the ordinary batched path instead.
function paragraphSize(node: Element): number | undefined {
  if (node.localName !== 'p' || node.querySelector(':not(strong, em, del, s, mark, code)')) return;
  const walker = node.ownerDocument.createTreeWalker(node, 0xFFFFFFFF);
  let count = 1;
  while (walker.nextNode()) if (++count >= 600) return;
  return count;
}

export function paragraphPatch(content: HTMLElement, before: ParsedMarkdown, after: ParsedMarkdown,
  sanitize: (html: string) => DocumentFragment) {
  const index = changedParagraph(before, after);
  if (index === undefined || content.childElementCount !== before.chunks.length) return;
  const current = content.children[index];
  if (current.getAttribute('data-qf-node') !== before.blocks[index].id || current.nextSibling?.nodeValue !== '\n') return;
  const fragment = sanitize(after.chunks[index]);
  const replacement = fragment.firstChild;
  if (!(replacement instanceof HTMLParagraphElement) || replacement.dataset.qfNode !== after.blocks[index].id
    || fragment.childNodes.length !== 2 || replacement.nextSibling?.nodeValue !== '\n') return;
  const size = paragraphSize(current);
  if (!size || size !== paragraphSize(replacement)) return;
  return { current, replacement };
}
