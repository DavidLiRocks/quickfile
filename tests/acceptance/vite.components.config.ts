import { defineConfig } from 'vite';
import { tmpdir } from 'node:os';
import path from 'node:path';
// A separate cache and strict port avoid reusing another chat's component server.
export default defineConfig(({ mode }) => ({
  cacheDir: path.join(tmpdir(), `fast-file-acceptance-vite-${mode}`),
  server: { host: '127.0.0.1', port: mode === 'acceptance-pdf' ? 1434 : 1457, strictPort: true },
  worker: { format: 'es' },
}));
