import path from 'node:path';
export const config = {
  specs: [path.resolve('src-tauri/tests/shell.native.spec.mjs')], maxInstances: 1,
  framework: 'mocha', reporters: ['spec'], mochaOpts: { timeout: 120000 }, logLevel: 'warn',
  before: async () => {
    // Select the one real product window explicitly. The optional mock/focus
    // companion plugin is absent, and no IPC command is mocked by these tests.
    await browser.switchToWindow(await browser.getWindowHandle());
  },
  services: [['@wdio/tauri-service', { driverProvider: 'embedded', embeddedPort: 4446,
    captureBackendLogs: false, captureFrontendLogs: false }]],
  capabilities: [{ browserName: 'tauri', 'tauri:options': {
    application: path.resolve('src-tauri/target/debug/bundle/macos/QuickFile M1 Test.app/Contents/MacOS/quickfile'),
  } }],
};
