import js from '@eslint/js';
import ts from 'typescript-eslint';

export default ts.config(
  { ignores: ['node_modules/**', 'dist/**', 'public/**', 'src-tauri/**', 'src/vendor/**', 'test-results/**', 'playwright-report/**',
    'tests/acceptance-02/generated/**', 'tests/acceptance-02/.tmp/**',
] },
  js.configs.recommended,
  ...ts.configs.recommended,
  {
    files: ['src/**/*.ts', 'tests/**/*.ts', '*.config.ts'],
    languageOptions: { globals: { window: 'readonly', document: 'readonly', navigator: 'readonly',
      console: 'readonly', performance: 'readonly', crypto: 'readonly', location: 'readonly',
      setTimeout: 'readonly', clearTimeout: 'readonly', fetch: 'readonly',
      URL: 'readonly', Blob: 'readonly', Worker: 'readonly', DOMException: 'readonly',
      AbortController: 'readonly', AbortSignal: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
      HTMLElement: 'readonly', HTMLButtonElement: 'readonly', HTMLImageElement: 'readonly',
      HTMLIFrameElement: 'readonly', MessageEvent: 'readonly', Event: 'readonly', PointerEvent: 'readonly',
      ResizeObserver: 'readonly', IntersectionObserver: 'readonly', requestAnimationFrame: 'readonly',
      cancelAnimationFrame: 'readonly', addEventListener: 'readonly', removeEventListener: 'readonly',
      atob: 'readonly', btoa: 'readonly', process: 'readonly', Buffer: 'readonly', globalThis: 'readonly' } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-control-regex': 'off',
    },
  },
  { files: ['**/*.mjs', 'eslint.config.js'], rules: { 'no-undef': 'off', '@typescript-eslint/no-require-imports': 'off' } },
);
