import assert from 'node:assert/strict';

// The Broker needs MessageAttachment, not SettingsSharePreference's AppHandle.
// Compile a byte-for-byte prefix of the captured adapter, never a mock type.
export function attachmentSource(bytes) {
  const boundary = Buffer.from('\npub(crate) struct SettingsSharePreference(pub tauri::AppHandle);');
  const end = bytes.indexOf(boundary);
  assert.ok(end > 0 && end === bytes.lastIndexOf(boundary), 'Unknown share adapter boundary');
  return bytes.subarray(0, end);
}

export function probeManifest(share, snapshotSha2) {
  return [
    '[package]', 'name = "quickfile-m03-5-bulk-native-probe"', 'version = "0.0.0"', 'edition = "2021"',
    '[features]', 'native-test = []', '[dependencies]',
    'serde = { version = "1", features = ["derive"] }', 'serde_json = "1"',
    'uuid = { version = "1", features = ["v4", "serde"] }',
    'cap-std = "4"', 'cap-fs-ext = "4"', 'sha2 = "0.10"', 'libc = "0.2"', 'percent-encoding = "2"', 'url = "2"',
    ...(share ? ['tempfile = "3"'] : []),
    ...(snapshotSha2 ? ['snapshot-sha2 = { package = "sha2", version = "0.11.3" }'] : []),
    'notify = { version = "=9.0.0", default-features = false, features = ["macos_fsevent"] }', '',
  ].join('\n');
}

// Cargo prunes unused packages and replaces the root when deriving a smaller
// crate. Require the registry identities and checksums to survive unchanged.
export function checkProbeLock(seed, resolved) {
  const identities = text => text.replaceAll('\r\n', '\n').split('[[package]]\n').slice(1)
    .map(block => block.split('\n').slice(0, 4).join('\n'));
  const allowed = new Set(identities(seed));
  const dependencies = identities(resolved).filter(row => !row.startsWith('name = "quickfile-m03-5-bulk-native-probe"\n'));
  assert.ok(dependencies.length, 'Resolved probe lock is empty');
  for (const row of dependencies) {
    assert.ok(row.includes('\nchecksum = "') && allowed.has(row), 'Probe package not in captured lock: ' + row);
  }
}

export function checkTestRun(stdout, full) {
  const passed = Number(/^test result: ok\. (\d+) passed; 0 failed;/m.exec(stdout)?.[1]);
  assert.ok(passed > 0, 'No native tests passed for this filter');
  if (full) {
    // The current default covers 28 Broker tests and four session tests.
    assert.ok(passed >= 32 && /^test result: ok\. \d+ passed; 0 failed; 0 ignored;/m.test(stdout),
      'Incomplete bulk regression suite');
    for (const name of ['thousand_distinct_real_files_', 'cancel_during_real_stage_', 'session_cancel_keeps_full_metadata_']) {
      assert.ok(stdout.includes('::' + name), 'Missing bulk regression: ' + name);
    }
  }
  return passed;
}
