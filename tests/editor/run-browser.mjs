import { build } from 'vite';
import { spawnSync } from 'node:child_process';
await build({ configFile: 'tests/editor/vite.config.ts' });
const result = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/editor/playwright.config.ts'], { stdio: 'inherit', env: { ...process.env, QUICKFILE_FRONTEND_BUILT: '1' } });
process.exitCode = result.status ?? 1;
