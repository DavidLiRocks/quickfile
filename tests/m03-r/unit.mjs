import { startVitest } from 'vitest/node';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
const cache = process.env.QF_PREVIEW_CACHE ?? await mkdtemp(path.join(os.tmpdir(), 'quickfile-preview-unit-'));
const context = await startVitest('test', ['tests/m03-r/compatibility.test.ts', 'tests/html/parser.test.ts', 'tests/unit/mermaid-policy.test.ts', 'tests/m03-0/preview-baseline.test.ts'], { root: process.cwd(), config: false, watch: false, include: ['tests/**/*.test.ts'], cacheDir: cache });
if (!context) process.exitCode = 1; else await context.close();
