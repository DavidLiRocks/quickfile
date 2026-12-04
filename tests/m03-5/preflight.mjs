import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { descriptor, sha256 } from './evidence.mjs';
const root = process.cwd(), out = path.resolve('docs/0.3/implementation/m03-5-attachments', `${new Date().toISOString().replaceAll(/[:.]/g, '-')}-preflight`);
await mkdir(out, { recursive: true });
const save = (name, data) => writeFile(path.join(out, name), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const paths = execFileSync('rg', ['--files', 'tests/m03-5', 'tests/m03-0', 'tests/acceptance/performance', 'src/contracts']).toString().trim().split('\n');
const files = [...new Set([...paths, 'src/native/bulk-open-client.ts', 'src-tauri/src/main.rs', 'src-tauri/src/native02.rs', 'src-tauri/src/open_events.rs', 'src-tauri/src/contracts03_bulk.rs', 'src/testing/acceptance-observer.ts', 'scripts/release.mjs', 'package.json', 'package-lock.json', 'docs/0.3/implementation/threads.json'])].sort();
await save('read-inputs.json', await Promise.all(files.map(file => descriptor(path.resolve(file), 'read-only-inventory', root))));
const originals = JSON.parse(await readFile('tests/fixtures/preview-regressions/manifest.json', 'utf8'));
const fixtureAudit = [];
for (const fixture of originals.fixtures) {
  const bytes = await readFile(path.join('tests/fixtures/preview-regressions', fixture.file));
  fixtureAudit.push({ id: fixture.id, expectedBytes: fixture.bytes, actualBytes: bytes.length, expectedSha256: fixture.sha256, actualSha256: sha256(bytes), matches: bytes.length === fixture.bytes && sha256(bytes) === fixture.sha256 });
}
await save('original-fixtures.json', fixtureAudit);
const old = JSON.parse(await readFile('tests/acceptance/evidence/performance/performance-current.json', 'utf8'));
const raw = (await readFile('tests/acceptance/evidence/performance/timings-completed.jsonl', 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
const rawGroups = new Map();
for (const row of raw) { const key = JSON.stringify([row.metric, row.buildFingerprint, row.fixtureManifestSha256, row.environmentFingerprint]); if (!rawGroups.has(key)) rawGroups.set(key, []); rawGroups.get(key).push(row); }
const scale = JSON.parse(await readFile('docs/0.3/implementation/m03-0-attachments/2026-12-02T05-39-48-363Z-scale-preparation/report.json', 'utf8'));
const report = { status: 'preparation-only-no-0.3-product-performance', currentCandidate: 'not-frozen', originalFixtures: fixtureAudit,
  inheritedScalePreparation: scale,
  historicalTimings: [...rawGroups.values()].map(rows => ({ metric: rows[0].metric, buildFingerprint: rows[0].buildFingerprint, records: rows.length, statuses: [...new Set(rows.map(row => row.status))], current03Evidence: false })),
  historicalRss: { sourceFingerprint: old.sourceFingerprint, status: old.rss.status, emptyStableBytes: old.rss.phases.find(row => row.scenario === 'empty')?.stableBytes, releaseReady: old.releaseReady, current03Evidence: false },
  gaps: ['0.3 installed candidate and SHA receipts not frozen', 'native picker/Finder/drop/session bulk entry and reserve-before-chunk remain unwired', 'native first-readable/version/per-diagram paint endpoints and clock association unverified', '20 independent attempts per actual 0.3 scenario unmeasured', 'whole exclusive main/WebContent/GPU/worker inventory unverified', '5x20 plus 100 rapid switches and all resource trends unmeasured', '1000-library 30min actual mixed workload unmeasured', '10000 present/missing stress and recovery unmeasured', '24GiB machine differs from 16GiB target', 'physical IME/install/signing/distribution proof unverified', 'T03-010 icon explicitly user-deferred; AC03-06 remains unverified'] };
await save('inventory.json', report);
const environment = [['sw_vers', []], ['uname', ['-a']], ['sysctl', ['-n', 'hw.model', 'hw.memsize', 'hw.ncpu']], ['node', ['--version']]].map(([file, args]) => { const r = spawnSync(file, args, { encoding: 'utf8' }); return { command: [file, ...args], code: r.status, stdout: r.stdout, stderr: r.stderr }; });
await save('environment.json', { timezone: 'Asia/Shanghai', environment });
await writeFile(path.join(out, 'git-status.txt'), execFileSync('git', ['status', '--short']), { flag: 'wx' });
console.log(JSON.stringify({ out, fixtureMatches: fixtureAudit.every(row => row.matches), historicalRows: raw.length, current03PerformanceVerdict: 'unverified' }));
