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

change_to_quickfile() {
  local qf_ext="$1" qf_status qf_index
  for qf_index in 1 2; do
    "$RUNNER_TEMP/qf-installed-ui" bind ".$qf_ext" > "$qf_out/bind-$qf_ext-$qf_index.ax.txt" || return 1
    node tests/acceptance-04/guest.mjs snapshot > "$qf_out/bind-$qf_ext-$qf_index.json" || return 1
    qf_status="$(node -p 'require(process.argv[1]).handlers.find(row=>row.extension===process.argv[2]).appPath' "$qf_out/bind-$qf_ext-$qf_index.json" "$qf_ext")"
    [[ "$qf_status" == "$qf_target" ]] && return 0
  done
  return 1
}

qf_result=0
for qf_ext in pdf json; do
  if ! change_to_quickfile "$qf_ext"; then
    echo "Could not complete $qf_ext association"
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
  if ! "$RUNNER_TEMP/qf-installed-ui" finder "$qf_file" | tee "$qf_out/finder-$qf_ext.txt"; then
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
JS
"$RUNNER_TEMP/qf-open" "$qf_target" --terminate
exit "$qf_result"
