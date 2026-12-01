import { createServer } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
const manifest = JSON.parse(fs.readFileSync(new URL('./reviewer-snapshot-start.json', import.meta.url)));
const root = manifest.snapshotRoot;
const server = await createServer({ configFile: false, root, publicDir: false,
  cacheDir: path.join(root, '.review-vite-cache'), optimizeDeps: { include: ['parse5'] },
  worker: { format: 'es' }, server: { host: '127.0.0.1', port: 1478, strictPort: true, watch: null, hmr: false } });
await server.listen(); console.log(`M2C_REVIEW ${root} http://127.0.0.1:1478`);
