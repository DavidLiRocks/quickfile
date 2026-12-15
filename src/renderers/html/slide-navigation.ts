const pickerSelector = 'select:not(:disabled):not([multiple])';

/** Look for a single deck of sibling slides with exactly one active page.
 * The page selector's options may only be populated once author scripts run. */
export function presentationSlides(doc: Document): HTMLElement[] | undefined {
  if (!doc.querySelector(pickerSelector)) return;
  const slides = [...doc.querySelectorAll<HTMLElement>('.slide[aria-hidden="true"], .slide[aria-hidden="false"]')];
  if (slides.length < 2 || slides.some(slide => slide.parentElement !== slides[0].parentElement)) return;
  if (slides.filter(slide => slide.getAttribute('aria-hidden') === 'false').length !== 1
    || slides.some(slide => !slide.querySelector('[data-qf-heading]'))) return;
  return slides;
}

/** Use the document's own page change handler so notes, counters and the
 * author's keyboard navigation all share the same current slide. */
export function observePresentation(changed: () => void) {
  const slides = presentationSlides(document);
  if (!slides) return;
  const headings = slides.map(slide => slide.querySelector<HTMLElement>('[data-qf-heading]'));
  const titles = headings.map(heading => heading?.textContent?.replace(/\s+/g, ' ').trim());
  const selectors = [...document.querySelectorAll<HTMLSelectElement>(pickerSelector)]
    .filter(select => select.options.length === slides.length && titles.every((title, index) =>
      title && select.options[index].text.endsWith(title)));
  if (selectors.length !== 1) return;
  const picker = selectors[0];
  const observer = new MutationObserver(changed);
  for (const slide of slides) observer.observe(slide, { attributeFilter: ['aria-hidden'] });
  // Overlapping handlers can open two modals in the same click. A second
  // display:none modal makes even the visible dialog's close button inert.
  const afterClick = () => {
    const opened = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]:modal')];
    if (opened.length < 2 || !opened.some(dialog => dialog.getClientRects().length)) return;
    for (const dialog of opened) if (getComputedStyle(dialog).display === 'none') dialog.close();
  };
  document.addEventListener('click', afterClick);
  return {
    current() {
      return headings[slides.findIndex(slide => slide.getAttribute('aria-hidden') === 'false')];
    },
    reveal(element: HTMLElement) {
      const index = slides.findIndex(slide => slide.contains(element));
      if (index < 0 || slides[index].getAttribute('aria-hidden') !== 'true' || picker.selectedIndex === index) return false;
      if (!picker.isConnected || picker.disabled || picker.options.length !== slides.length) return false;
      picker.selectedIndex = index;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
      // NAVIGATE already reports synchronous changes with the request ID.
      observer.takeRecords();
      return true;
    },
    dispose() { observer.disconnect(); document.removeEventListener('click', afterClick); },
  };
}
