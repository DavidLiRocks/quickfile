import { createServer } from 'vite';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../../../../..');
const server = await createServer({ configFile: false, root,
  cacheDir: path.join(root, '.review-vite-cache'),
  server: { host: '127.0.0.1', port: 1477, strictPort: true, watch: null, hmr: false },
  worker: { format: 'es' },
});
await server.listen();
console.log(`REVIEW_SNAPSHOT_SERVER ${root} http://127.0.0.1:1477`);
