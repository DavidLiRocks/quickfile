import { defineConfig } from 'vitest/config';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
export default defineConfig({
  cacheDir: join(tmpdir(), `qf-m03-2-vitest-${process.pid}`),
  test: { include: ['tests/m03-2/*.test.ts'], environment: 'node' },
});
