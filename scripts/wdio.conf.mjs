import path from 'node:path';
export const config = {
  specs:[path.resolve('scripts/native.spec.mjs')], maxInstances:1,
  framework:'mocha', reporters:['spec'], mochaOpts:{timeout:120000}, logLevel:'warn',
  services:[['@wdio/tauri-service',{driverProvider:'embedded',embeddedPort:4445,captureBackendLogs:false,captureFrontendLogs:false}]],
  capabilities:[{browserName:'tauri','tauri:options':{application:path.resolve('src-tauri/target/debug/bundle/macos/Fast File.app/Contents/MacOS/fast-file')}}],
};
