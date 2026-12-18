import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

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
  if (process.env.GITHUB_ACTIONS === 'true') {
    // GitHub clips annotations at 4 KiB. Keep the failure at the end of the log.
    const escape = text => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    const header = escape(`${command} ${args.join(' ')} failed (${spawnError?.message ?? signal ?? code}).\n`);
    const output = Buffer.from(escape(stripVTControlCharacters(tail).trimEnd()));
    let start = Math.max(0, output.length + Buffer.byteLength(header) - 4096);
    // Skip continuation bytes if the cut falls inside a UTF-8 character.
    while ((output[start] & 0xc0) === 0x80) start++;
    console.error(`::error::${header}${output.toString('utf8', start)}`);
  } else if (spawnError) console.error(spawnError.message);
  process.exitCode = code || 1;
});
