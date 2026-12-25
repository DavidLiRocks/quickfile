// Build an opt-in macOS diagnostic in a fresh directory. No hooks or additional
// capabilities are installed in the product checkout or release build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build } from 'vite';

assert.equal(process.platform, 'darwin');
const out = path.resolve(process.argv[2]);
mkdirSync(out, { mode: 0o700 });
const native = path.join(out, 'src-tauri');
const tag = randomUUID();
const identifier = 'dev.quickfile.soak.x' + tag;
const name = 'ReaderSoak-' + tag;
const bundle = path.join(out, name + '.app');
const read = file => readFileSync(file, 'utf8');
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const run = (tool, ...args) => execFileSync(tool, args, { stdio: 'inherit' });
function replace(text, before, after) {
  assert.equal(text.split(before).length, 2, 'Check diagnostic insertion point ' + before);
  return text.replace(before, () => after);
}
function patch(file, before, after) {
  const target = path.join(native, file);
  writeFileSync(target, replace(read(target), before, after));
}
for (const dir of ['src', 'public', 'src-tauri']) {
  cpSync(dir, path.join(out, dir), {
    recursive: true, filter: file => !/^src-tauri\/(target|gen|permissions)$/.test(file),
  });
}
const config = JSON.parse(read('src-tauri/tauri.conf.json'));
Object.assign(config, { identifier, productName: name });
const mac = JSON.parse(read('src-tauri/tauri.macos.conf.json'));
delete mac.bundle;
// On a dedicated test desktop keep this window visible without repeatedly
// activating the app or changing the WebView's background scheduling policy.
const floating = process.env.QF_SOAK_FLOAT === '1';
if (floating) mac.app.windows[0].alwaysOnTop = true;
writeFileSync(path.join(native, 'tauri.conf.json'), JSON.stringify(config));
writeFileSync(path.join(native, 'tauri.macos.conf.json'), JSON.stringify(mac));
const capability = JSON.parse(read('src-tauri/capabilities/main.json'));
capability.permissions.push('core:window:allow-set-size');
writeFileSync(path.join(native, 'capabilities/main.json'), JSON.stringify(capability));

// Require a synthetic run root, disable folder agents, and use a distinct profile
// even for successive launches of the same instrumented binary.
patch('src/main.rs', 'let root = app.path().app_data_dir()?;', `
            assert_eq!(app.config().identifier, "${identifier}");
            let parent = std::env::temp_dir().canonicalize()?;
            assert!(parent.file_name().unwrap().to_string_lossy().starts_with("reader-soak-"));
            let root = parent.join("profile");`);
patch('src/main.rs', 'platform_associations::macos::html_folders::resume_at_launch(app.handle());', 'let _ = &root;');
patch('src/main.rs', 'performance_observer::shutdown();', `performance_observer::shutdown();
                std::fs::write(std::env::temp_dir().join(format!("exited-{}", std::process::id())), "ok").unwrap();`);
// Enable only existing native counters in the copy. A cancelled flag alone
// does not prove the worker, its child processes or PDF snapshot are gone.
const grep = path.join(native, 'src/list_search/grep.rs');
writeFileSync(grep, read(grep).replaceAll('#[cfg(test)]', ''));
patch('src/list_search/pdf.rs', '#[cfg(test)]\n    pub(super) fn snapshot_bytes', 'pub(super) fn snapshot_bytes');
patch('src/list_search.rs', 'impl SearchService {', `impl SearchService {
    pub fn soak_snapshot(&self) -> serde_json::Value {
        let state = self.0.state.lock().unwrap();
        let job = state.active.as_ref();
        let lease = job.and_then(|j| j.lease.lock().unwrap().clone());
        let (grep, peak) = grep::process_counts();
        serde_json::json!({
            "running": state.running, "pending": state.pending.is_some(),
            "request": job.map(|j| j.id), "lease": lease.is_some(),
            "bytes": lease.map_or(0, |l| l.snapshot_bytes()), "grep": grep, "peak": peak
        })
    }`);
patch('src/performance_observer.rs', '    observe(window, None)', `
    use tauri::Manager;
    let search = window.state::<crate::broker::list_search::SearchService>().soak_snapshot();
    let mut value = observe(window, None)?;
    value["search"] = search;
    value["plan"] = serde_json::from_str(&std::env::var("QF_SOAK_PLAN").unwrap()).unwrap();
    Ok(value)`);

await build({
  build: { outDir: path.join(out, 'dist') },
  plugins: [{
    name: 'reader-soak', enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/main.ts')) {
        code = replace(code, 'appUpdater: macos', 'appUpdater: false');
        return replace(code, 'void app.initialize();',
          "void import('/tests/reader-soak/driver.mjs').then(({ exercise }) => exercise(app, appTheme));");
      }
      if (id.endsWith('/src/app/text-product-renderers.ts')) {
        return replace(code, 'parseResultCache ??= new MarkdownParseResultCache();',
          'parseResultCache ??= new MarkdownParseResultCache(); globalThis.soakCache = parseResultCache;');
      }
      if (id.endsWith('/src/native/list-search-client.ts')) {
        return replace(code, 'sequence = event.seq;', 'sequence = event.seq; globalThis.soakEvent?.(event, signal);');
      }
    },
  }],
});
const target = path.resolve('.cache/reader-soak-target');
run('cargo', 'build', '--release', '--locked', '--target-dir', target, '--manifest-path', path.join(native, 'Cargo.toml'));
mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true });
const binary = path.join(bundle, 'Contents/MacOS', name);
copyFileSync(path.join(target, 'release/quickfile'), binary);
const plist = path.join(bundle, 'Contents/Info.plist');
writeFileSync(plist, JSON.stringify({
  CFBundleIdentifier: identifier, CFBundleName: name, CFBundleExecutable: name,
  CFBundleVersion: config.version, CFBundlePackageType: 'APPL', NSHighResolutionCapable: true,
}));
run('/usr/bin/plutil', '-convert', 'xml1', plist);
run('/usr/bin/codesign', '--sign', '-', '--force', bundle);
run('/usr/bin/codesign', '--verify', '--strict', bundle);
run('swiftc', 'tests/reader-soak/Launch.swift', '-o', path.join(out, 'launch'));
run('clang', '-O2', 'tests/acceptance/performance/coalition.c', '-o', path.join(out, 'coalition'));
writeFileSync(path.join(out, 'diagnostic.json'), JSON.stringify({
  identifier, bundle, binary, sha256: hash(binary), version: config.version, builtAt: new Date(), floating,
  driver: hash('tests/reader-soak/driver.mjs'), layer: 'instrumented macOS release, local synthetic data',
}, null, 2));
