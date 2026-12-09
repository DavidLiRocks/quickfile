#!/bin/bash
set -euo pipefail
qf_tools="$(cd "$(dirname "$0")" && pwd)"
qf_out="$PWD/test-results/isolated-install"
qf_target=/Applications/QuickFile.app
qf_session="$HOME/Library/Application Support/dev.quickfile.reader/session-v2.json"
node tests/acceptance-04/guest.mjs check
qf_fixture="$(node -p 'require(process.argv[1]).root' "$qf_out/fixtures.json")"
xcrun swiftc tests/m03-5/os-open.swift -o "$RUNNER_TEMP/qf-open"
xcrun swiftc "$qf_tools/InstalledUI.swift" -o "$RUNNER_TEMP/qf-installed-ui"
"$RUNNER_TEMP/qf-open" "$qf_target" "$qf_out/no-inputs.json"
node tests/acceptance-04/guest.mjs snapshot > "$qf_out/association-start.json"

cp "$qf_session" "$qf_out/association-start-session.json"

change_to_quickfile() {
  local qf_ext="$1" qf_expected_id="$2" qf_mode
  for qf_mode in alternate quickfile; do
    "$RUNNER_TEMP/qf-installed-ui" bind ".$qf_ext" "$qf_mode" > "$qf_out/bind-$qf_ext-$qf_mode.ax.txt" 2>&1 || return 1
    node tests/acceptance-04/guest.mjs snapshot > "$qf_out/bind-$qf_ext-$qf_mode.json" || return 1
  done
  node --input-type=module - "$qf_out" "$qf_ext" "$qf_expected_id" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const [out, ext, expected] = process.argv.slice(2);
const snapshot = mode => JSON.parse(fs.readFileSync(path.join(out, `bind-${ext}-${mode}.json`), 'utf8')).handlers;
assert.equal(snapshot('alternate').find(row => row.extension === ext).appID, expected);
assert.equal(snapshot('quickfile').find(row => row.extension === ext).appPath, '/Applications/QuickFile.app');
assert.deepEqual(snapshot('quickfile').filter(row => row.extension !== ext),
  snapshot('alternate').filter(row => row.extension !== ext));
JS
}

quit_quickfile() {
  "$RUNNER_TEMP/qf-open" "$qf_target" --terminate || return 1
  for qf_round in $(seq 1 60); do
    if ! pgrep -f '^/Applications/QuickFile[.]app/Contents/MacOS/quickfile($| )' >/dev/null; then return 0; fi
    sleep 0.25
  done
  return 1
}

qf_result=0
for qf_ext in pdf json; do
  if [[ "$qf_ext" == pdf ]]; then qf_expected_id=com.apple.Preview; else qf_expected_id=com.apple.dt.Xcode; fi
  if ! change_to_quickfile "$qf_ext" "$qf_expected_id"; then
    echo "Could not complete $qf_ext association"
    qf_result=1
    continue
  fi
  if ! quit_quickfile; then
    echo "Could not quit QuickFile before the $qf_ext Finder cold launch"
    qf_result=1
    continue
  fi
  if [[ "$qf_ext" == pdf ]]; then
    qf_existing="Open PDF.pdf"
  else
    qf_existing="Open JSON.json"
  fi
  qf_file="$qf_fixture/Finder selected.$qf_ext"
  cp "$qf_fixture/$qf_existing" "$qf_file"
  if ! "$RUNNER_TEMP/qf-installed-ui" finder "$qf_file" 2>&1 | tee "$qf_out/finder-$qf_ext.txt"; then
    qf_result=1
    continue
  fi
  qf_seen=0
  for qf_round in $(seq 1 60); do
    if node -e 'const [session,input]=process.argv.slice(1); if(!require(session).documents.some(entry=>entry.path===input)) process.exit(1);' "$qf_session" "$qf_file" 2>/dev/null; then
      qf_seen=1; break
    fi
    sleep 0.25
  done
  if [[ "$qf_seen" -ne 1 ]]; then
    echo "Finder opened QuickFile but the session did not record $qf_ext"
    qf_result=1
  fi
done
node tests/acceptance-04/guest.mjs snapshot > "$qf_out/association-end.json"
cp "$qf_session" "$qf_out/association-session.json"
node --input-type=module - "$qf_out" <<'JS' || qf_result=1
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const out = process.argv[2];
const read = name => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'));
const before = read('association-start.json').handlers;
const after = read('association-end.json').handlers;
const changed = new Set(['pdf', 'json']);
assert.deepEqual(after.filter(row => !changed.has(row.extension)), before.filter(row => !changed.has(row.extension)));
assert(after.filter(row => changed.has(row.extension)).every(row => row.appPath === '/Applications/QuickFile.app'));
const originalSession = read('association-start-session.json');
const finalSession = read('association-session.json');
const originalReading = new Set(originalSession.order.readingIds);
assert.deepEqual(finalSession.order.pinnedIds, originalSession.order.pinnedIds);
assert.deepEqual(finalSession.order.readingIds.filter(id => originalReading.has(id)), originalSession.order.readingIds);
JS
"$RUNNER_TEMP/qf-open" "$qf_target" --terminate
exit "$qf_result"
