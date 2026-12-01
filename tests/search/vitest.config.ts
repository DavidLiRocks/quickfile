import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/search/**/*.test.ts'], environment: 'node' } });
