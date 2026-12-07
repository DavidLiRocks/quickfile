#!/bin/bash
set -euo pipefail

qf_tools="$(cd "$(dirname "$0")" && pwd -P)"
qf_out="$(cd "$1" && pwd -P)"
node tests/acceptance-04/guest.mjs check > "$qf_out/guest.json"
qf_app=/Applications/QuickFile.app
qf_session="$HOME/Library/Application Support/dev.quickfile.reader/session-v2.json"
test ! -e "$qf_session"
qf_tmp="$(mktemp -d)"
trap 'rm -rf "$qf_tmp"' EXIT
qf_tmp="$(cd "$qf_tmp" && pwd -P)"
qf_target="$qf_tmp/季度 dossier/Matching document.txt"
qf_control="$qf_tmp/Control document.txt"
mkdir -p "$(dirname "$qf_target")"
printf 'Synthetic document with no search needle in its body.\n' > "$qf_target"
printf 'Synthetic unmatched control.\n' > "$qf_control"
node -p 'JSON.stringify(process.argv.slice(1))' "$qf_control" "$qf_target" > "$qf_out/inputs.json"
xcrun swiftc tests/m03-5/os-open.swift -o "$qf_tmp/os-open"
xcrun swiftc -O "$qf_tools/InstalledSearchIME.swift" -framework Carbon -o "$qf_tmp/installed-ime"
"$qf_tmp/os-open" "$qf_app" "$qf_out/inputs.json" > "$qf_out/open.json"
node --input-type=module - "$qf_session" "$qf_out/inputs.json" "$qf_out/session-inventory.json" <<'JS'
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
const [session, inputs, output] = process.argv.slice(2);
const expected = JSON.parse(await readFile(inputs)).sort();
const deadline = Date.now() + 30_000;
let actual = [];
do {
  const saved = await readFile(session).then(JSON.parse, error => {
    if (error.code !== 'ENOENT') throw error;
    return { documents: [] };
  });
  actual = saved.documents.map(row => row.path).sort();
  assert(actual.every(path => expected.includes(path)), 'Guest session contains documents outside the fixture');
  if (actual.length === expected.length) break;
  await delay(250);
} while (Date.now() < deadline);
assert.deepEqual(actual, expected, 'Installed candidate did not register both fixture paths');
await writeFile(output, JSON.stringify({ expected, actual }, null, 2) + '\n', { flag: 'wx' });
JS
"$qf_tmp/installed-ime" "$qf_target" "$qf_control" "$qf_out" | tee "$qf_out/ime.jsonl"
