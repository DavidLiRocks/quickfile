import { defineConfig } from 'vitest/config';
// Full repository unit coverage without the root build's dist/samples cleanup hook.
export default defineConfig({ cacheDir: '/tmp/quickfile-m03-1-unit-cache',
  define: { __QUICKFILE_ACCEPTANCE__: JSON.stringify(process.env.QUICKFILE_ACCEPTANCE_BUILD === '1') },
  worker: { format: 'es' }, test: { include: ['tests/**/*.test.ts'] } });
