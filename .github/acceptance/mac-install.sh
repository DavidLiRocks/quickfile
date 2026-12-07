#!/bin/bash
# An isolated GitHub runner owns /Applications and the synthetic account.
set -euo pipefail
qf_tools="$(cd "$(dirname "$0")" && pwd)"
qf_target=/Applications/QuickFile.app
qf_out="$PWD/test-results/isolated-install"
qf_session="$HOME/Library/Application Support/dev.quickfile.reader/session-v2.json"
mkdir -p "$qf_out"
node tests/acceptance-04/guest.mjs check > "$qf_out/guest.json"
test -w /Applications && test ! -e "$qf_target"
git rev-parse HEAD > "$qf_out/subject.txt"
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
node tests/acceptance-04/guest.mjs snapshot > "$qf_out/baseline.json"
cp "$qf_session" "$qf_out/baseline-session.json"

qf_install_status=0
bash scripts/install-macos.sh --dmg "$1" 2>&1 | tee "$qf_out/installer.log" || qf_install_status=$?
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
assert.equal(installed.executableSha256, launched.executableSha256);
assert.equal(baseline.sessionSha256, installed.sessionSha256);
assert.deepEqual(baseline.handlers, installed.handlers);
assert.deepEqual(baseline.handlers, launched.handlers);
assert.deepEqual(after.order, before.order);
assert.equal(after.activeDocumentId, before.activeDocumentId);
const state = ({ documents }) => documents.map(({ id, path, group, viewState }) => ({ id, path, group, viewState }));
assert.deepEqual(state(after), state(before));
fs.writeFileSync(path.join(out, 'migration-comparison.json'), JSON.stringify({ baseline: baseline.version, candidate: launched.version,
    sessionItems: after.documents.length, associationReadbacks: launched.handlers.length,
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
