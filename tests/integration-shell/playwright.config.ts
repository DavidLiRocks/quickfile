import {defineConfig,devices} from '@playwright/test';
export default defineConfig({testDir:'.',testMatch:'**/shell.spec.ts',workers:1,timeout:45000,
  reporter:[['list'],['json',{outputFile:'/tmp/fast-file-m6-browser.json'}]],outputDir:'/tmp/fast-file-m6-browser',
  use:{baseURL:'http://127.0.0.1:1466',viewport:{width:1180,height:800},trace:'retain-on-failure'},
  projects:[{name:'chromium',use:{...devices['Desktop Chrome'],permissions:['local-network-access']}},{name:'webkit',use:{...devices['Desktop Safari']}}],
  webServer:{command:'npx vite --config tests/integration-shell/vite.config.ts --host 127.0.0.1 --port 1466 --strictPort',url:'http://127.0.0.1:1466/tests/integration-shell/fixture.html',cwd:'../..',reuseExistingServer:false}});
