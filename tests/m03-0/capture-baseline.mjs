import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
const root = process.cwd();
if (!existsSync('docs/specs/0.3/README.md')) throw new Error('Run from project root');
const runId = `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-${process.pid}`;
const out = path.resolve('docs/0.3/implementation/m03-0-attachments', runId);
mkdirSync(out, { recursive: true });
const sha = b => createHash('sha256').update(b).digest('hex');
function save(name, bytes) { writeFileSync(path.join(out, name), bytes, { flag: 'wx' }); }
function command(file, args) { const r = spawnSync(file, args, { cwd: root, encoding: 'utf8' }); return { command: [file, ...args], status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error?.message }; }
save('git-status.txt', execFileSync('git', ['status', '--porcelain=v1', '-uall']));
save('git-diff.patch', execFileSync('git', ['diff', '--binary'], { maxBuffer: 64 * 1024 * 1024 }));
save('git-diff-cached.patch', execFileSync('git', ['diff', '--cached', '--binary']));
const paths = [...new Set(execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { maxBuffer: 32 * 1024 * 1024 }).toString().split('\0').filter(Boolean))].sort();
const files = paths.filter(p => existsSync(p) && lstatSync(p).isFile() && !p.startsWith('docs/0.3/implementation/m03-0-attachments/')).map(p => { const b = readFileSync(p); return { path: p, bytes: b.length, sha256: sha(b) }; });
const sourceFiles = files.filter(f => /^(src\/|src-tauri\/(src\/|capabilities\/|Cargo\.|tauri\.|build\.rs|Info\.plist)|quicklook\/|scripts\/|package(?:-lock)?\.json$|[^/]+\.config\.|tsconfig\.json$)/.test(f.path));
const fixtureFiles = files.filter(f => /^(tests\/fixtures\/|tests\/acceptance\/performance\/fixtures\.mjs|tests\/acceptance-02\/fixtures)/.test(f.path));
const fingerprint = list => sha(JSON.stringify(list));
const inventory = { schemaVersion: 1, runId, createdAt: new Date().toISOString(), timezone: 'Asia/Shanghai', head: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(), excludes: ['ignored files (node_modules, target, artifacts, generated assets)', 'this append-only evidence directory'], sourceFingerprint: fingerprint(sourceFiles), fixtureFingerprint: fingerprint(fixtureFiles), sourceFiles, fixtureFiles, files };
save('source-inputs.json', JSON.stringify(inventory, null, 2) + '\n');
const checks = [['sw_vers', []], ['uname', ['-a']], ['sysctl', ['-n', 'hw.model', 'hw.memsize', 'hw.ncpu']], ['node', ['--version']], ['npm', ['--version']], ['rustc', ['--version', '--verbose']], ['cargo', ['--version']], ['swift', ['--version']], ['xcodebuild', ['-version']]].map(([f, a]) => command(f, a));
save('environment.json', JSON.stringify({ runId, checks }, null, 2) + '\n');
save('entrypoints.json', JSON.stringify({ runId, scripts: JSON.parse(readFileSync('package.json')).scripts, native: ['cargo test --locked --manifest-path src-tauri/Cargo.toml', 'cargo check --locked --manifest-path src-tauri/Cargo.toml'], baselineIsFeatureAcceptance: false }, null, 2) + '\n');
console.log(JSON.stringify({ out, runId, sourceFingerprint: inventory.sourceFingerprint, files: files.length, toolFailures: checks.filter(c => c.status !== 0).map(c => c.command) }, null, 2));
