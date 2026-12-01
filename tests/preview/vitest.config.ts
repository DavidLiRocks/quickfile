import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/preview/**/*.test.ts'], environment: 'node' } });
