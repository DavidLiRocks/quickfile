import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/domain/*.test.ts', 'tests/m03-1/*.test.ts', 'tests/pdf/outline.test.ts', 'tests/ui/controller-intent.test.ts'], reporters: ['default'] } });
