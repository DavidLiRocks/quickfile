import { defineConfig } from 'vite';
import { htmlRunnerPlugin } from './runner-plugin';
export default defineConfig({ plugins: [htmlRunnerPlugin()], worker: { format: 'es' } });
