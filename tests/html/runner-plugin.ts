import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { build, type Plugin } from 'vite';

/** Exercise the same classic-IIFE entry/path required by prepare-assets, without
 * editing its production responsibilities or relying on generated public files. */
export function htmlRunnerPlugin(): Plugin {
  let pending: Promise<string> | undefined;
  const code = () => pending ??= build({
    configFile: false, publicDir: false, logLevel: 'silent',
    build: { write: false, target: 'safari16', minify: true,
      lib: { entry: 'src/renderers/html/product-bridge-runner.ts', name: 'QuickFileHtmlProductBridge', formats: ['iife'], fileName: () => 'html-product-bridge.js' },
    },
  }).then(result => {
    if (Array.isArray(result)) {
      const chunk = result.flatMap(output => output.output).find(item => item.type === 'chunk');
      if (chunk?.type === 'chunk') return chunk.code;
    }
    throw new Error('HTML_RUNNER_BUILD_FAILED');
  });
  const productPolicy = JSON.parse(readFileSync(new URL('../../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).app.security.csp as string;
  const policyHeader = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const url = new URL(request.url ?? '/', 'http://fixture.invalid');
    if (url.pathname === '/tests/html/fixture.html') {
      const mode = url.searchParams.get('parent-csp');
      if (mode === 'product-script') response.setHeader('Content-Security-Policy', "script-src 'self' 'wasm-unsafe-eval'");
      else if (mode === 'full-product') response.setHeader('Content-Security-Policy', productPolicy);
    }
    next();
  };
  return {
    name: 'html-test-runner',
    configureServer(server) {
      server.middlewares.use(policyHeader);
      server.middlewares.use('/runtime/html-product-bridge.js', (_request, response, next) => {
        void code().then(source => {
          response.statusCode = 200; response.setHeader('Content-Type', 'text/javascript'); response.setHeader('Cache-Control', 'no-store'); response.end(source);
        }, next);
      });
    },
    configurePreviewServer(server) { server.middlewares.use(policyHeader); },
    async generateBundle() { this.emitFile({ type: 'asset', fileName: 'runtime/html-product-bridge.js', source: await code() }); },
  };
}
