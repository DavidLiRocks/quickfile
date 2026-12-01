import { assertFormatSize, type FormatLanguage } from './contracts';

let python: Promise<(text: string) => string> | undefined;
let go: Promise<(text: string) => string> | undefined;
async function pythonEngine() {
  const [{ default: init, Workspace, PositionEncoding }, { default: wasmUrl }] = await Promise.all([
    import('@astral-sh/ruff-wasm-web'), import('@astral-sh/ruff-wasm-web/ruff_wasm_bg.wasm?url'),
  ]);
  await init({ module_or_path: wasmUrl });
  const workspace = new Workspace({ 'target-version': 'py313', 'line-length': 88, format: { 'quote-style': 'double', 'indent-style': 'space' } }, PositionEncoding.Utf16);
  return (text: string) => workspace.format(text);
}
async function goEngine() {
  const [{ default: init, format }, { default: wasmUrl }] = await Promise.all([import('@wasm-fmt/gofmt/web'), import('@wasm-fmt/gofmt/wasm?url')]);
  await init(wasmUrl);
  return format;
}
/** Invoked in a disposable worker. No config discovery, file IO, user imports, eval or execution. */
export async function formatText(language: FormatLanguage, text: string): Promise<string> {
  assertFormatSize(text);
  let result: string;
  switch (language) {
    case 'json': result = (await import('./json')).formatJson(text); break;
    case 'xml': result = (await import('./xml')).formatXml(text); break;
    case 'html': result = (await import('./html')).formatHtml(text); break;
    case 'python': {
      try { result = (await (python ??= pythonEngine()))(text); }
      catch (error) { python = undefined; throw error; }
      break;
    }
    case 'go': {
      try { result = (await (go ??= goEngine()))(text); }
      catch (error) { go = undefined; throw error; }
      break;
    }
    case 'javascript': case 'jsx': {
      const [prettier, acorn, estree] = await Promise.all([import('prettier/standalone'), import('prettier/plugins/acorn'), import('prettier/plugins/estree')]);
      const options = { filepath: 'source.js', tabWidth: 2, useTabs: false, printWidth: 80,
        semi: true, singleQuote: false, endOfLine: 'lf' as const, embeddedLanguageFormatting: 'off' as const };
      try { result = await prettier.format(text, { ...options, parser: 'acorn', plugins: [acorn, estree] }); }
      catch (cause) {
        // Acorn handles standard JS/JSX quickly. Preserve the existing Babel
        // syntax support (decorators, Flow, proposals) only on parser rejection.
        // Printing/runtime failures must not be hidden by a second engine.
        if (!(cause instanceof SyntaxError) || !('loc' in cause)) throw cause;
        result = await prettier.format(text, { ...options, parser: 'babel', plugins: [await import('prettier/plugins/babel'), estree] });
      }
      break;
    }
    default: {
      const prettier = await import('prettier/standalone');
      const plugins = language === 'css' ? [await import('prettier/plugins/postcss')]
        : [await import('prettier/plugins/babel'), await import('prettier/plugins/estree'), ...(language === 'typescript' || language === 'tsx' ? [await import('prettier/plugins/typescript')] : [])];
      const parser = language === 'css' ? 'css' : language === 'typescript' || language === 'tsx' ? 'typescript' : 'babel';
      result = await prettier.format(text, { parser, plugins, filepath: language === 'tsx' ? 'source.tsx' : language === 'typescript' ? 'source.ts' : 'source.js',
        tabWidth: 2, useTabs: false, printWidth: 80, semi: true, singleQuote: false, endOfLine: 'lf', embeddedLanguageFormatting: 'off' });
    }
  }
  assertFormatSize(result); return result;
}
