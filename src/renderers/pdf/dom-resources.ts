/** Only public PDF.js/browser APIs are used; no transport or FontLoader internals. */
export interface PdfDomResources {
  readonly ownerDocument: HTMLDocument;
  ownFilterFactory(factory: object): void;
  dispose(): void;
}

/**
 * PDF.js clears its FontLoader only after the worker acknowledges Terminate.
 * Give each loading task an ownerDocument facade so its exact FontFace/style
 * objects remain reclaimable even when that acknowledgement never arrives.
 * The underlying document and rendering realm stay the same. No globals change.
 */
export function createPdfDomResources(document: HTMLDocument): PdfDomResources {
  const faces = new Set<FontFace>();
  const sheets = new Set<CSSStyleSheet>();
  const styles = new Set<HTMLStyleElement>();
  const filters = new Set<object>();
  let disposed = false;

  const nativeFonts = document.fonts;
  const fontSet: FontFaceSet | undefined = nativeFonts && new Proxy(nativeFonts, {
    get(target, key) {
      if (key === 'add') return (face: FontFace) => {
        if (!disposed) { target.add(face); faces.add(face); }
        return fontSet;
      };
      // A late FontLoader.clear() may run after our finally cleanup. Never let it
      // delete a font belonging to the shell or a newer/retained PDF instance.
      if (key === 'delete') return (face: FontFace) => faces.delete(face) ? target.delete(face) : false;
      if (key === 'clear') return () => { for (const face of faces) target.delete(face); faces.clear(); };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const ownerDocument = new Proxy(document, {
    get(target, key) {
      if (key === 'fonts') return fontSet;
      if (key === 'adoptedStyleSheets') {
        if (!target.adoptedStyleSheets) return target.adoptedStyleSheets;
        const snapshot = [...target.adoptedStyleSheets];
        // FontLoader uses the public adoptedStyleSheets array's push(), then
        // assigns a filtered array during clear(). Record only that insertion.
        Object.defineProperty(snapshot, 'push', { value: (...added: CSSStyleSheet[]) => {
          if (disposed) return snapshot.length;
          const current = target.adoptedStyleSheets;
          const fresh = added.filter(sheet => !current.includes(sheet));
          target.adoptedStyleSheets = [...current, ...fresh];
          for (const sheet of fresh) sheets.add(sheet);
          return Array.prototype.push.apply(snapshot, added);
        } });
        return snapshot;
      }
      if (key === 'createElement') return (tag: string, options?: ElementCreationOptions) => {
        const element = target.createElement(tag, options);
        if (tag.toLowerCase() === 'style') {
          const style = element as HTMLStyleElement;
          if (disposed) {
            style.disabled = true;
            // A late fallback font bind can append synchronously after creation.
            // Remove it after that stack, without observing any other document DOM.
            void Promise.resolve().then(() => style.remove());
          } else styles.add(style);
        }
        return element;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, key, value) {
      if (key === 'adoptedStyleSheets') {
        if (disposed) return true;
        const keep = new Set<CSSStyleSheet>(value as CSSStyleSheet[]);
        // Re-read the actual collection: another adapter can have adopted sheets
        // since FontLoader took its snapshot. Preserve all unowned instances.
        target.adoptedStyleSheets = target.adoptedStyleSheets.filter(sheet => !sheets.has(sheet) || keep.has(sheet));
        for (const sheet of sheets) if (!keep.has(sheet)) sheets.delete(sheet);
        return true;
      }
      return Reflect.set(target, key, value, target);
    },
  });

  const destroyFilter = (factory: object) => {
    if ('destroy' in factory && typeof factory.destroy === 'function') factory.destroy();
  };
  return {
    ownerDocument,
    ownFilterFactory(factory) {
      if (disposed) destroyFilter(factory);
      else filters.add(factory);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const errors: unknown[] = [];
      const attempt = (cleanup: () => void) => { try { cleanup(); } catch (error) { errors.push(error); } };
      // filterFactory is the instance exposed by PDFDocumentProxy's public getter.
      // Its destroy() is synchronous and idempotent in the locked PDF.js version.
      for (const factory of filters) attempt(() => destroyFilter(factory));
      for (const face of faces) attempt(() => { nativeFonts.delete(face); });
      if (sheets.size) attempt(() => { document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => !sheets.has(sheet)); });
      for (const style of styles) attempt(() => style.remove());
      filters.clear(); faces.clear(); sheets.clear(); styles.clear();
      if (errors.length) throw new AggregateError(errors, 'PDF DOM resource cleanup failed');
    },
  };
}
