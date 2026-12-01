import { defineConfig } from 'vitest/config';
export default defineConfig({ test: {
  include: ['docs/0.2/implementation/review-m02-1-attachments/*.test.ts', 'tests/domain/**/*.test.ts'],
  environment: 'node', reporters: ['verbose'],
} });
