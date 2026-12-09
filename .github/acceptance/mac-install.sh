#!/bin/bash
# An isolated GitHub runner owns /Applications and the synthetic account.
set -euo pipefail
qf_tools="$(cd "$(dirname "$0")" && pwd)"
qf_target=/Applications/QuickFile.app
qf_out="$PWD/test-results/isolated-install"
qf_data="$HOME/Library/Application Support/dev.quickfile.reader"
qf_session="$qf_data/session-v2.json"
mkdir -p "$qf_out"
qf_candidate_dmg="$1"
qf_candidate_evidence="$2"
node tests/acceptance-04/guest.mjs check > "$qf_out/guest.json"
test -w /Applications && test ! -e "$qf_target"
git rev-parse HEAD > "$qf_out/subject.txt"
node --input-type=module - "$qf_candidate_dmg" "$qf_candidate_evidence" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const [dmg, evidence] = process.argv.slice(2);
const verified = JSON.parse(fs.readFileSync(evidence, 'utf8'));
assert.equal(verified.layer, 'published-dmg-static-baseline');
assert.equal(verified.installerSha256, createHash('sha256').update(fs.readFileSync(dmg)).digest('hex'));
JS
cp "$qf_candidate_evidence" "$qf_out/package-evidence.json"
sw_vers > "$qf_out/os.txt"
swift -e 'import ApplicationServices; print("AXIsProcessTrusted=\(AXIsProcessTrusted())"); print("CGPreflightPostEventAccess=\(CGPreflightPostEventAccess())"); print("CGPreflightScreenCaptureAccess=\(CGPreflightScreenCaptureAccess())")' > "$qf_out/gui-access.txt"

qf_dmg="$RUNNER_TEMP/QuickFile_0.3.1_aarch64.dmg"
curl --silent --show-error --fail --location --retry 3 --output "$qf_dmg" https://github.com/DavidLiRocks/quickfile/releases/download/v0.3.1/QuickFile_0.3.1_aarch64.dmg
printf '%s  %s\n' f7ebb5d01c2298a1118c54da2e1e93c9187e76ed5aa02beba608287b7e4b5cf3 "$qf_dmg" | shasum -a 256 -c -
qf_mount="$(mktemp -d)"
hdiutil attach -readonly -nobrowse -mountpoint "$qf_mount" "$qf_dmg"
trap 'hdiutil detach "$qf_mount"' EXIT
ditto "$qf_mount/QuickFile.app" "$qf_target"
codesign --verify --deep --strict "$qf_target"
hdiutil detach "$qf_mount"
trap - EXIT
node tests/acceptance-04/install-fixtures.mjs > "$qf_out/fixtures.json"
qf_fixture="$(node -p 'require(process.argv[1]).root' "$qf_out/fixtures.json")"
qf_inputs="$qf_fixture/quicklook-inputs.json"
xcrun swiftc tests/m03-5/os-open.swift -o "$RUNNER_TEMP/qf-open"
node --input-type=module -e 'import fs from "node:fs"; import path from "node:path"; const dir=process.argv[1]; console.log(JSON.stringify(["Open Markdown.md","Open JSON.json","Open PDF.pdf"].map(name=>path.join(dir,name))));' "$qf_fixture" > "$qf_out/migration-inputs.json"
printf '[]\n' > "$qf_out/no-inputs.json"

wait_for_session() {
  for qf_round in $(seq 1 120); do
    if node --input-type=module -e 'import fs from "node:fs"; const [session,inputs]=process.argv.slice(1); const saved=JSON.parse(fs.readFileSync(session)); const wanted=JSON.parse(fs.readFileSync(inputs)); if (saved.documents.length !== wanted.length || !wanted.every(path=>saved.documents.some(entry=>entry.path===path))) process.exit(1);' "$qf_session" "$qf_out/migration-inputs.json" 2>/dev/null; then return; fi
    sleep 0.5
  done
  return 1
}

quit_quickfile() {
  "$RUNNER_TEMP/qf-open" "$qf_target" --terminate
  for qf_round in $(seq 1 100); do
    if ! pgrep -f '^/Applications/QuickFile[.]app/Contents/MacOS/quickfile($| )'; then return; fi
    sleep 0.25
  done
  return 1
}

"$RUNNER_TEMP/qf-open" "$qf_target" "$qf_out/migration-inputs.json" > "$qf_out/baseline-open.json"
wait_for_session
quit_quickfile
# Add distinct state to the app-generated synthetic library before the DMG swap.
node --input-type=module - "$qf_session" "$qf_data/settings-v1.json" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const [file, settings] = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
assert.equal(state.documents.length, 3);
const order = state.order.readingIds.filter(id => id !== state.activeDocumentId);
assert.equal(order.length, 2);
state.order = { pinnedIds: order, readingIds: [state.activeDocumentId] };
for (const [index, id] of order.entries()) {
  const doc = state.documents.find(row => row.id === id);
  doc.group = 'pinned';
  doc.pinnedAt = Date.now();
  doc.pinOrder = index + 1;
}
state.documents.find(row => row.id === state.activeDocumentId).viewState = {
  kind: 'pdf', page: 2, pageRatio: 0, zoom: { mode: 'fit-width' },
};
fs.writeFileSync(file + '.qf-probe', JSON.stringify(state) + '\n', { flag: 'wx' });
fs.renameSync(file + '.qf-probe', file);
const prefs = JSON.parse(fs.readFileSync(settings, 'utf8'));
Object.assign(prefs, { theme: 'light', locale: 'en' });
fs.writeFileSync(settings + '.qf-probe', JSON.stringify(prefs) + '\n', { flag: 'wx' });
fs.renameSync(settings + '.qf-probe', settings);
JS
cp "$qf_data/settings-v1.json" "$qf_out/baseline-settings.json"
node tests/acceptance-04/guest.mjs snapshot > "$qf_out/baseline.json"
cp "$qf_session" "$qf_out/baseline-session.json"

qf_install_status=0
bash scripts/install-macos.sh --dmg "$qf_candidate_dmg" 2>&1 | tee "$qf_out/installer.log" || qf_install_status=$?
printf '%s\n' "$qf_install_status" > "$qf_out/installer-exit.txt"
qf_installer_records="$HOME/Library/Application Support/QuickFile Installer Backups"
if [[ -d "$qf_installer_records" ]]; then
  mkdir -p "$qf_out/installer-records"
  find "$qf_installer_records" -type f \( -name '*.stdout' -o -name '*.stderr' -o -name '*.parsed' -o -name 'install-status.txt' \) \
    -exec cp {} "$qf_out/installer-records/" \;
fi
/usr/bin/pluginkit -m -A -D -vv -i dev.quickfile.reader.quicklook.markdown \
  -p com.apple.quicklook.preview > "$qf_out/provider-immediate.txt" 2>&1 || true
node tests/acceptance-04/guest.mjs snapshot > "$qf_out/after-install.json"
"$RUNNER_TEMP/qf-open" "$qf_target" "$qf_out/no-inputs.json" > "$qf_out/candidate-open.json"
wait_for_session
node tests/acceptance-04/guest.mjs snapshot > "$qf_out/after-launch.json"
xcrun swiftc "$qf_tools/InstalledUI.swift" -o "$RUNNER_TEMP/qf-installed-ui"
"$RUNNER_TEMP/qf-installed-ui" settings > "$qf_out/installed-settings-ax.txt" || true
quit_quickfile
cp "$qf_session" "$qf_out/candidate-session.json"
cp "$qf_data/settings-v1.json" "$qf_out/candidate-settings.json"

node --input-type=module - "$qf_out" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const out = process.argv[2];
const read = name => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'));
const baseline = read('baseline.json');
const installed = read('after-install.json');
const launched = read('after-launch.json');
const before = read('baseline-session.json');
const after = read('candidate-session.json');
assert.equal(baseline.version, '0.3.1');
assert.equal(installed.version, '0.4.0');
assert.equal(installed.executableSha256, read('package-evidence.json').executableSha256);
assert.equal(installed.executableSha256, launched.executableSha256);
assert.equal(baseline.sessionSha256, installed.sessionSha256);
const ownId = 'dev.quickfile.reader';
const controls = new Set(baseline.handlers.filter(row => row.appID !== ownId).map(row => row.extension));
assert.deepEqual(baseline.handlers.filter(row => controls.has(row.extension)),
  installed.handlers.filter(row => controls.has(row.extension)));
assert.deepEqual(baseline.handlers, launched.handlers);
const transientOwnReadback = installed.handlers.flatMap((row, index) =>
  row.appID !== baseline.handlers[index].appID ? [{ extension: row.extension, observedDuringReplacement: row.appID }] : []);
assert.deepEqual(read('candidate-settings.json'), read('baseline-settings.json'));
assert.deepEqual(after.order, before.order);
assert.equal(after.activeDocumentId, before.activeDocumentId);
const state = ({ documents }) => documents.map(({ id, path, group, viewState }) => ({ id, path, group, viewState }));
const asById = session => state(session).sort((a, b) => a.id.localeCompare(b.id));
assert.deepEqual(asById(after).map(({ viewState, ...document }) => document),
  asById(before).map(({ viewState, ...document }) => document));
const active = after.documents.find(row => row.id === after.activeDocumentId);
assert.equal(active.viewState.page, 2);
fs.writeFileSync(path.join(out, 'migration-comparison.json'), JSON.stringify({ baseline: baseline.version, candidate: launched.version,
    sessionItems: after.documents.length, pinned: after.order.pinnedIds.length, restoredPdfPage: active.viewState.page,
    associationReadbacks: launched.handlers.length, transientOwnReadback,
    candidateExecutableSha256: launched.executableSha256, provider: launched.plugInKit }, null, 2));
JS

# Cold extension construction on a VM can take longer than a fixed three-second
# snapshot. Keep the original host and allow twelve seconds per panel.
qf_host="$RUNNER_TEMP/QfPreviewHost.swift"
sed 's/\.now() + 3/.now() + 12/' tests/document-preview/SystemPreviewHost.swift > "$qf_host"
xcrun swiftc -parse-as-library "$qf_host" -framework AppKit -framework Quartz -o "$RUNNER_TEMP/qf-preview-host"
mkdir -p "$qf_out/quicklook"
"$RUNNER_TEMP/qf-preview-host" "$qf_inputs" "$qf_out/quicklook"

xcrun swift "$qf_tools/PreviewText.swift" "$qf_out/quicklook"
exit "$qf_install_status"
