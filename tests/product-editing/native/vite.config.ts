import { defineConfig } from 'vite';
import path from 'node:path';
export default defineConfig({ root: path.resolve(import.meta.dirname), publicDir: path.resolve(import.meta.dirname, '../../../public'),
  define: { __QUICKFILE_ACCEPTANCE__: 'false' }, build: { target: 'safari16', manifest: true }, worker: { format: 'es' } });
