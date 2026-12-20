export async function copyText(text: string, html?: string): Promise<void> {
  if (html === undefined && navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
  if (html !== undefined && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
    return navigator.clipboard.write([new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([html], { type: 'text/html' }),
    })]);
  }
  // Some desktop WebViews only support synchronous copy during a user gesture.
  const copy = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/plain', text);
    if (html !== undefined) event.clipboardData?.setData('text/html', html);
    event.preventDefault();
  };
  document.addEventListener('copy', copy, { once: true });
  try {
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    document.removeEventListener('copy', copy);
  }
}

/** Export semantic formatting only. Never pass resource URLs, private IDs,
 * interactive controls or application styles to the receiving application. */
export function markdownClipboard(content: HTMLElement): { text: string; html: string } {
  const fragment = content.cloneNode(true) as HTMLElement;
  for (const node of fragment.querySelectorAll('button, [hidden], .qf-diagram-toolbar, .qf-diagram-status, .katex-html')) node.remove();
  for (const image of fragment.querySelectorAll('img')) image.replaceWith(image.alt);
  for (const input of fragment.querySelectorAll('input')) input.replaceWith(input.checked ? '☑ ' : '☐ ');
  for (const node of fragment.querySelectorAll('svg,canvas,math')) node.replaceWith(node.querySelector('annotation')?.textContent ?? '');
  for (const node of fragment.querySelectorAll('*')) {
    for (const name of node.getAttributeNames()) node.removeAttribute(name);
  }
  // innerText on a detached tree loses paragraph breaks. Measure a clean
  // offscreen copy, without selecting, focusing or mutating the live preview.
  fragment.className = 'rw-copy-measure';
  fragment.setAttribute('aria-hidden', 'true');
  document.body.append(fragment);
  try { return { text: fragment.innerText, html: fragment.innerHTML }; }
  finally { fragment.remove(); }
}
