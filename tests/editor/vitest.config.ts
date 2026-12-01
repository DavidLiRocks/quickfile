import { defineConfig } from 'vitest/config';
export default defineConfig({ root: new URL('../..', import.meta.url).pathname, test: { include: ['tests/editor/**/*.test.ts', 'tests/formatters/**/*.test.ts'], environment: 'node' } });
