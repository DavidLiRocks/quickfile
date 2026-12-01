import { defineConfig } from 'vitest/config';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../../../../..');
export default defineConfig({ root, cacheDir: path.join(root, '.review-vitest-cache'),
  test: { environment: 'node', reporters: ['verbose'], include: [
    'docs/0.2/implementation/review-m02-1-attachments/intent.test.ts',
    'docs/0.2/implementation/review-m02-1-attachments/recheck-9a3b3abe/unit-extra.test.ts',
    'tests/ui/controller-intent.test.ts', 'tests/domain/controller-order.test.ts',
    'tests/domain/controller-window.test.ts', 'tests/domain/command-router.test.ts',
  ] },
});
