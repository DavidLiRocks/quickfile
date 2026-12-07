#!/bin/bash
set -euo pipefail

# The installed search runner owns the guest account and a fresh destination.
node tests/acceptance-04/guest.mjs check
qf_app=/Applications/QuickFile.app
test ! -e "$qf_app" && test ! -L "$qf_app"
qf_release="$(cd "$1" && pwd -P)"
qf_out="$2"
qf_dmg="$qf_release/QuickFile_0.4.0_aarch64.dmg"
qf_evidence="$qf_release/installation-evidence.json"
qf_local="$qf_out/search-verified-copy.json"
qf_checksum="$qf_out/search-dmg.sha256"
mkdir -p "$qf_out"

qf_version="$(node --input-type=module - "$qf_dmg" "$qf_evidence" "$qf_release/build-receipt.json" "$qf_checksum" <<'JS'
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [dmg, evidenceFile, receiptFile, checksumFile] = process.argv.slice(2);
const hash = data => createHash('sha256').update(data).digest('hex');
const evidence = JSON.parse(readFileSync(evidenceFile));
const receiptBytes = readFileSync(receiptFile);
const receipt = JSON.parse(receiptBytes);
assert.equal(evidence.layer, 'release-package-static');
assert.equal(receipt.buildMode, 'release');
assert.equal(evidence.buildReceiptSha256, hash(receiptBytes));
for (const key of ['version', 'sourceFingerprint', 'installerSha256', 'executableSha256']) {
  assert.equal(evidence[key], receipt[key], key);
}
assert.match(evidence.version, /^\d+\.\d+\.\d+$/);
const digest = hash(readFileSync(dmg));
assert.equal(digest, evidence.installerSha256, 'Downloaded DMG differs from verified release');
writeFileSync(checksumFile, `${digest}  ${path.basename(dmg)}\n`, { flag: 'wx' });
console.log(evidence.version);
JS
)"
node scripts/verify-release-install.mjs --published-dmg "$qf_dmg" --checksum "$qf_checksum" \
  --version "$qf_version" --output "$qf_local"
qf_source="$(node --input-type=module - "$qf_local" "$qf_evidence" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const [local, reference] = process.argv.slice(2).map(file => JSON.parse(readFileSync(file)));
for (const key of ['version', 'identifier', 'executableSha256', 'installerSha256', 'comparedFiles', 'comparedExecutablePaths']) {
  assert.deepEqual(local[key], reference[key], key);
}
console.log(local.installedApp);
JS
)"

# Finder and Quick Look provider election belong to the migration job.
/usr/bin/ditto "$qf_source" "$qf_app"
/usr/bin/codesign --verify --deep --strict "$qf_app"
/bin/cp "$qf_evidence" "$qf_out/search-release-evidence.json"
