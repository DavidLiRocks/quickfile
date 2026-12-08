import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

// Filesystem/watch tests require a runner-owned root, never an arbitrary user path.
const temporary = await mkdtemp(path.join(tmpdir(), 'quickfile-rust-tests-'));
const fixtureRoot = path.join(temporary, 'fs');
await mkdir(fixtureRoot, { mode: 0o700 });
const env = { ...process.env, QF_M03_2_FS_ROOT: fixtureRoot };
delete env.QF_M03_2_FD_CHILD;
delete env.QF_M03_2_FD_LOW_HARD_CHILD;
delete env.QF_M03_2_WATCH_CHILD;
try {
  process.exitCode = await new Promise((resolve, reject) => {
    const child = spawn(process.env.CARGO ?? path.join(homedir(), '.cargo/bin/cargo'),
      ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', ...process.argv.slice(2)],
      { env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', code => resolve(code ?? 1));
  });
} finally {
  await rm(temporary, { recursive: true, force: true });
}
