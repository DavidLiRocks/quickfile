import { defineConfig } from 'vitest/config';
import fs from 'node:fs';
const { snapshotRoot: root } = JSON.parse(fs.readFileSync(new URL('./reviewer-snapshot-start.json', import.meta.url)));
export default defineConfig({ root, cacheDir: `${root}/.review-vitest-cache`, test: { environment: 'node', include: ['tests/workspace/*.test.ts'], reporters: ['verbose'] } });
