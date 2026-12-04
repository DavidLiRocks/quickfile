import { spawn } from 'node:child_process';

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error('Usage: node scripts/ci-run.mjs COMMAND [ARGS...]');

const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
let tail = '', spawnError;
for (const name of ['stdout', 'stderr']) {
  child[name].on('data', bytes => {
    process[name].write(bytes);
    tail = (tail + bytes.toString()).slice(-64 * 1024);
  });
}
child.once('error', error => { spawnError = error; });
child.once('close', (code, signal) => {
  if (code === 0 && !spawnError) return;
  const message = `${command} ${args.join(' ')} failed (${spawnError?.message ?? signal ?? code}).\n${tail}`;
  if (process.env.GITHUB_ACTIONS === 'true') {
    const escaped = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    console.error(`::error::${escaped}`);
  } else if (spawnError) console.error(spawnError.message);
  process.exitCode = code || 1;
});
