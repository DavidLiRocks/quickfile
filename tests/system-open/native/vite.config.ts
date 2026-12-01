import { defineConfig } from 'vite';
import path from 'node:path';
export default defineConfig({ root: import.meta.dirname, publicDir: path.resolve(import.meta.dirname, '../../../public'),
  define: { __FAST_FILE_ACCEPTANCE__: 'false' }, build: { target: 'safari16' }, worker: { format: 'es' } });
