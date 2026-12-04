import { defineConfig } from 'vitest/config';
import { tmpdir } from 'node:os';
import path from 'node:path';
export default defineConfig({
  cacheDir: path.join(tmpdir(), `quickfile-m03-5-vitest-${process.pid}`),
  test: { include: ['tests/m03-5/bulk-open-client.test.ts', 'tests/m03-5/bulk-open-coordinator.test.ts'], maxWorkers: 1, fileParallelism: false },
});
