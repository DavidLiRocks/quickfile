import { defineConfig } from 'vitest/config';
// Reuse existing independent logic tests; no fixture reader is substituted for the product shell.
export default defineConfig({ test: {
  include: ['tests/domain/**/*.test.ts', 'tests/markdown/**/*.test.ts', 'tests/pdf/**/*.test.ts', 'tests/diagrams/**/*.test.ts', 'tests/unit/**/*.test.ts'],
  environment: 'node',
} });
