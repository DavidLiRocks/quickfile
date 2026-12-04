import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from '../html/runner-plugin';
export default defineConfig({ plugins: [htmlRunnerPlugin()], optimizeDeps: { include: ['mermaid', 'flowchart.js', 'raphael', '@viz-js/viz', 'pdfjs-dist', 'markdown-it', 'markdown-it-task-lists', 'dompurify'] }, worker: { format: 'es' }, build: { target: 'safari16', outDir: '/tmp/quickfile-m02-search-build', rollupOptions: { input: 'tests/search/fixture.html' } } });
