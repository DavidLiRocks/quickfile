import path from 'node:path';
export const config = {
  specs: [path.resolve('tests/integration-shell/product.native.spec.mjs')], maxInstances: 1,
  framework: 'mocha', reporters: ['spec'], mochaOpts: { timeout: 120000 }, logLevel: 'warn',
  before: async () => { await browser.switchToWindow(await browser.getWindowHandle()); },
  services: [['@wdio/tauri-service', { driverProvider: 'embedded', embeddedPort: 4466,
    captureBackendLogs: false, captureFrontendLogs: false }]],
  capabilities: [{ browserName: 'tauri', 'tauri:options': {
    application: path.resolve('src-tauri/target/debug/bundle/macos/QuickFile M6 Test.app/Contents/MacOS/quickfile'),
  } }],
};
