import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const cache = path.resolve('.cache/maintenance-20261204/platform/installer-tests');
const installer = path.resolve('scripts/install-macos.sh');
const id = 'dev.quickfile.reader';
const posix = { skip: process.platform === 'win32' ? 'Private installer fixture requires POSIX Bash/awk; every macOS API is shimmed.' : false };

// Private executable copies only: every macOS API is a shim, and all filesystem
// destinations are mkdtemp-owned. Production has no test flags or alternate root.
async function fixture(t, scenario) {
  await mkdir(cache, { recursive: true });
  const root = await mkdtemp(path.join(cache, `${scenario}-`));
  await writeFile(path.join(root, 'package.json'), '{"type":"commonjs"}\n');
  const applications = path.join(root, 'Applications'), tools = path.join(root, 'tools');
  await mkdir(applications); await mkdir(tools); await mkdir(path.join(root, 'tmp')); await mkdir(path.join(root, 'home'));
  const destination = path.join(applications, 'QuickFile.app'), source = path.join(root, 'source/QuickFile.app');
  const exe = `#!${process.execPath}\nconst fs = require('node:fs');\nfs.writeFileSync(process.env.MOCK_DEFAULTS, '{"pdf":"dev.quickfile.reader","md":"dev.quickfile.reader"}');\nfs.appendFileSync(process.env.MOCK_TOOL_LOG, JSON.stringify({tool:'unexpected-app-launch',args:process.argv.slice(2)})+'\\n');\nprocess.exit(99);\n`;
  const defaults = path.join(root, 'finder-defaults.json');
  const before = '{"pdf":"fixture.preview","md":"fixture.editor","json":"fixture.another"}';
  await writeFile(defaults, before);
  async function app(folder, version) {
    await mkdir(path.join(folder, 'Contents/MacOS'), { recursive: true });
    await mkdir(path.join(folder, 'Contents/PlugIns/QuickFileQuickLook.appex/Contents'), { recursive: true });
    await writeFile(path.join(folder, 'build-id'), version);
    await writeFile(path.join(folder, 'Contents/Info.plist'), JSON.stringify({ CFBundleIdentifier: id, CFBundleExecutable: 'quickfile', ...(version === 'old' ? { QFFileAssociationSetupVersion: 1 } : { QFFileAssociationPolicy: 'user-selected' }) }));
    await writeFile(path.join(folder, 'Contents/PlugIns/QuickFileQuickLook.appex/Contents/Info.plist'), JSON.stringify({ CFBundleIdentifier: `${id}.quicklook.markdown`, CFBundleVersion: version === 'old' ? '0.3.1' : '0.4.0', NSExtension: { NSExtensionPointIdentifier: 'com.apple.quicklook.preview', NSExtensionAttributes: { QLSupportedContentTypes: ['net.daringfireball.markdown', 'com.adobe.pdf'] } } }));
    await writeFile(path.join(folder, 'Contents/MacOS/quickfile'), exe, { mode: 0o700 });
  }
  await app(source, scenario === 'older-package' ? 'old' : 'new');
  const dmg = path.join(root, 'source/QuickFile.dmg');
  if (scenario.startsWith('dmg-')) await writeFile(dmg, 'synthetic disk image');
  if (!['final-verify-no-old', 'fresh'].includes(scenario)) await app(destination, 'old');
  const shim = `const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const a=process.argv.slice(2), tool=path.basename(process.argv[1]), root=process.env.MOCK_ROOT;
fs.appendFileSync(process.env.MOCK_TOOL_LOG,JSON.stringify({tool,args:a})+'\\n');
if(tool==='uname'){console.log('Darwin');process.exit(0);}
if(tool==='pgrep')process.exit(1);
if(tool==='hdiutil'){
  const mountRecord=path.join(root,'mount.json');
  const mount=a.at(-1);
  if(a[0]==='attach'){
    if(a.length!==6||a[2]!=='-readonly'||a[3]!=='-nobrowse'||a[4]!=='-mountpoint')process.exit(85);
    fs.cpSync(path.join(root,'source/QuickFile.app'),path.join(mount,'QuickFile.app'),{recursive:true});
    fs.writeFileSync(mountRecord,mount);
    fs.writeFileSync(path.join(root,'mounted-path.receipt'),mount);
  } else if(a[0]==='detach'){
    if(a.length!==2||fs.readFileSync(mountRecord,'utf8')!==mount)process.exit(86);
    if(process.env.MOCK_SCENARIO==='dmg-detach-fails')process.exit(87);
    fs.rmSync(path.join(mount,'QuickFile.app'),{recursive:true});
    fs.unlinkSync(mountRecord);
  } else process.exit(88);
  process.exit(0);
}
if(tool==='codesign'){const p=a.at(-1);if(p===process.env.MOCK_APPLICATIONS+'/QuickFile.app'&&fs.readFileSync(path.join(p,'build-id'),'utf8')==='new'){if(process.env.MOCK_SCENARIO==='destination-replaced'){fs.renameSync(p,path.join(root,'displaced-new.app'));fs.mkdirSync(p);fs.writeFileSync(path.join(p,'build-id'),'unknown');process.exit(74);}if(process.env.MOCK_SCENARIO.startsWith('final-verify-'))process.exit(73);}process.exit(0);}
if(tool==='plutil'){const key=a[a.indexOf('-extract')+1],file=a.at(-1);let value=JSON.parse(fs.readFileSync(file,'utf8'));for(const part of key.split('.'))value=value?.[part];if(value===undefined)process.exit(1);console.log(typeof value==='object'?JSON.stringify(value):String(value));process.exit(0);}
if(tool==='ditto'){const src=a.at(-2),dest=a.at(-1);if(a.includes('-c')){fs.writeFileSync(dest,JSON.stringify({recoveredVersion:fs.readFileSync(path.join(src,'build-id'),'utf8')}));}else fs.cpSync(src,dest,{recursive:true});process.exit(0);}
if(tool==='unzip'){JSON.parse(fs.readFileSync(a.at(-1),'utf8'));process.exit(0);}
if(tool==='shasum'){console.log(crypto.createHash('sha256').update(fs.readFileSync(a.at(-1))).digest('hex')+'  '+a.at(-1));process.exit(0);}
if(tool==='stat'){const st=fs.lstatSync(a.at(-1),{bigint:true});console.log(st.dev+':'+st.ino+':'+st.uid);process.exit(0);}
if(tool==='perl'){const i=a.indexOf('--'),command=a.slice(i+2);if(i<0||!command[0]?.startsWith(root+'/tools/'))process.exit(92);const r=require('node:child_process').spawnSync(command[0],command.slice(1),{encoding:'utf8',timeout:3500});process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');process.exit(r.status??93);}
if(tool==='pluginkit'){
  const state=path.join(root,'provider-state.json'), p=process.env.MOCK_APPLICATIONS+'/QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex';
  const scenario=process.env.MOCK_SCENARIO;
  const s=fs.existsSync(state)?JSON.parse(fs.readFileSync(state)):{};
  if(a[0]==='-a'){
    if(a.length!==2||a[1]!==p||scenario==='provider-add-fail')process.exit(94);
    s.adds=(s.adds??0)+1;
  } else if(a[0]==='-e'){
    if(a.join('|')!=='-e|use|-i|${id}.quicklook.markdown|-p|com.apple.quicklook.preview')process.exit(90);
    s.enabled=true;
  } else if(a[0]==='-m'){
    if(a.join('|')!=='-m|-A|-D|-v|-v|-i|${id}.quicklook.markdown|-p|com.apple.quicklook.preview')process.exit(95);
    s.queries=(s.queries??0)+1;
    const visible=s.adds>0&&scenario!=='provider-missing'
      &&(scenario!=='provider-no-matches-then-current'||s.adds===2)
      &&(!['provider-auto-converges','provider-foreign-before-readd'].includes(scenario)||s.queries>=3);
    if(!visible||scenario==='provider-malformed-no-matches'){
      console.log('  (no matches)');
      if(scenario==='provider-malformed-no-matches')console.log('unexpected diagnostic');
      fs.writeFileSync(state,JSON.stringify(s));
      process.exit(0);
    }
    const previous=scenario==='provider-stale-persistent'||scenario==='provider-stale-with-foreign'
      ||scenario==='provider-mixed'||(scenario==='provider-stale-refresh'&&s.adds===1);
    const version=scenario==='provider-stale'||(scenario==='provider-stale-after-enable'&&s.enabled)
      ?'0.3.0':previous?'0.3.1':'0.4.0';
    const records=[];
    const record=(where,uuid,version,mark)=>
      mark+'    ${id}.quicklook.markdown('+version+')\\n            Path = '+where+'\\n            UUID = '+uuid+'\\n             SDK = com.apple.quicklook.preview\\n';
    if(scenario!=='dmg-source-only')records.push(record(p,'0EBBA70A-2334-4A11-A5DE-2C2A277B741B',version,s.enabled?'+':' '));
    if(['dmg-cached-source','dmg-unknown-source','dmg-source-only','dmg-foreign-cached','dmg-remounted'].includes(scenario)){
      const mounted=fs.readFileSync(path.join(root,'mounted-path.receipt'),'utf8');
      const sourcePath=path.join(scenario==='dmg-foreign-cached'?root+'/another-volume':mounted,
        'QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex');
      if(scenario==='dmg-remounted') {
        fs.mkdirSync(mounted);
        fs.writeFileSync(path.join(mounted,'unexpected-owner'), 'keep');
      }
      records.push(record(sourcePath,'F2DFB901-F42E-4DF4-A920-02872C4AADB5',scenario==='dmg-unknown-source'?'0.3.0':'0.4.0',' '));
    }
    if(scenario==='dmg-upgrade'&&fs.existsSync(path.join(root,'mount.json')))records.push(record(path.join(fs.readFileSync(path.join(root,'mount.json'),'utf8'),'QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex'),'F2DFB901-F42E-4DF4-A920-02872C4AADB5',version,' '));
    if(scenario==='upgrade'||scenario==='dmg-upgrade')records.push(record(p,'3E95220B-8990-4AA6-86E4-746F386674E8','0.3.1','='));
    if(scenario==='provider-mixed')records.push(record(p,'3E95220B-8990-4AA6-86E4-746F386674E8','0.4.0',' '));
    if(['provider-ambiguous','provider-stale-with-foreign','provider-foreign-before-readd'].includes(scenario))records.push(record(root+'/Other/QuickFile.app/Contents/PlugIns/QuickFileQuickLook.appex','3E95220B-8990-4AA6-86E4-746F386674E8',version,' '));
    for (const entry of records) console.log(entry);
    const count=records.length;
    console.log(' ('+count+' plug-in'+(count===1?'':'s')+')');
  } else process.exit(91);
  fs.writeFileSync(state,JSON.stringify(s));
  process.exit(0);
}
throw Error('unmocked tool '+tool);`;
  for (const tool of ['uname', 'pgrep', 'codesign', 'plutil', 'ditto', 'unzip', 'shasum', 'stat', 'pluginkit', 'perl', 'hdiutil']) {
    await writeFile(path.join(tools, tool), `#!${process.execPath}\n${shim}`, { mode: 0o700 });
  }
  let text = await readFile(installer, 'utf8');
  assert.ok(text.includes("destination='/Applications/QuickFile.app'"));
  text = text.replace("destination='/Applications/QuickFile.app'", 'destination="$MOCK_APPLICATIONS/QuickFile.app"')
    .replace('[[ -d /Applications && -w /Applications ]]', '[[ -d "$MOCK_APPLICATIONS" && -w "$MOCK_APPLICATIONS" ]]')
    .replace('stage="/Applications/', 'stage="$MOCK_APPLICATIONS/')
    .replace('$HOME/Library/Application Support/QuickFile Installer Backups', '$MOCK_BACKUP_HOME/Library/Application Support/QuickFile Installer Backups')
    .replace('${TMPDIR:-/tmp}', '$MOCK_TMP')
    .replace('[[ "$EUID" -ne 0 ]]', '[[ "$EUID" -ge 0 ]]');
  for (const tool of ['uname', 'pgrep', 'codesign', 'plutil', 'ditto', 'unzip', 'shasum', 'stat', 'pluginkit', 'perl', 'hdiutil']) text = text.replaceAll(`/usr/bin/${tool}`, `'${path.join(tools, tool).replaceAll("'", "'\\''")}'`);
  const privateScript = path.join(root, 'install.private.sh'); await writeFile(privateScript, text);
  const command = ['bash', privateScript, ...(scenario.startsWith('dmg-') ? ['--dmg', dmg] : ['--app', source])];
  const run = spawnSync(command[0], command.slice(1), { encoding: 'utf8', timeout: 25_000,
    env: { ...process.env, MOCK_ROOT: root, MOCK_DEFAULTS: defaults, MOCK_SCENARIO: scenario, MOCK_APPLICATIONS: applications, MOCK_BACKUP_HOME: path.join(root, 'home'), MOCK_TMP: path.join(root, 'tmp'), MOCK_TOOL_LOG: path.join(root, 'tools.jsonl') } });
  await writeFile(path.join(root, 'run.json'), JSON.stringify({ command, status: run.status, signal: run.signal, error: run.error?.message, stdout: run.stdout, stderr: run.stderr }, null, 2));
  t.diagnostic(`private evidence: ${root}`);
  assert.ifError(run.error);
  const backupBase = path.join(root, 'home/Library/Application Support/QuickFile Installer Backups');
  const record = path.join(backupBase, (await readdir(backupBase))[0]);
  const log = (await readFile(path.join(root, 'tools.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(await readFile(defaults, 'utf8'), before);
  assert.ok(log.every(row => row.tool !== 'unexpected-app-launch'));
  return { root, destination, record, run, log };
}

test('final destination verification failure restores the old app', posix, async t => {
  const f = await fixture(t, 'final-verify-fail');
  assert.notEqual(f.run.status, 0);
  assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'old');
});
test('verified replacement remains recoverable when Quick Look registration fails', posix, async t => {
  const f = await fixture(t, 'provider-add-fail');
  assert.notEqual(f.run.status, 0);
  assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'new');
  assert.equal(JSON.parse(await readFile(path.join(f.record, 'previous-app.zip'))).recoveredVersion, 'old');
  assert.match(await readFile(path.join(f.record, 'install-status.txt'), 'utf8'), /destinationVerified=1\ndefaultHandlerChange=not-requested\nproviderRegistered=0/);
});
test('installer rejects an older package that can change defaults on launch', posix, async t => {
  const f = await fixture(t, 'older-package');
  assert.notEqual(f.run.status, 0);
  assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'old');
  assert.ok(f.log.every(row => !['pluginkit', 'ditto'].includes(row.tool)));
});
for (const scenario of ['fresh', 'upgrade']) {
  test(`${scenario} keeps Finder defaults and verifies exact own-provider registration and election`, posix, async t => {
    const f = await fixture(t, scenario);
    assert.equal(f.run.status, 0, f.run.stderr);
    assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'new');
    const backup = path.join(f.record, 'previous-app.zip');
    if (scenario === 'upgrade') assert.equal(JSON.parse(await readFile(backup, 'utf8')).recoveredVersion, 'old');
    else await assert.rejects(readFile(backup), { code: 'ENOENT' });
    assert.match(await readFile(path.join(f.record, 'install-status.txt'), 'utf8'), /defaultHandlerChange=not-requested\nproviderRegistered=1\nproviderEnabled=1\nactualDispatch=unverified/);
    assert.ok(!(await readdir(f.record)).some(file => file.startsWith('file-associations')));
    const calls = f.log.filter(row => row.tool === 'pluginkit');
    assert.equal(calls.filter(row => row.args[0] === '-a').length, 1);
    assert.equal(calls.filter(row => row.args[0] === '-e').length, 1);
    assert.ok(calls.filter(row => row.args[0] === '-m').length <= 3);
    assert.match(await readFile(path.join(f.record, 'provider-query-2.parsed'), 'utf8'), /activeVersion=0\.4\.0/);
  });
}
test('DMG upgrade detaches the staged source copy before PlugInKit work', posix, async t => {
  const f = await fixture(t, 'dmg-upgrade');
  assert.equal(f.run.status, 0, f.run.stderr);
  const detach = f.log.findIndex(({ tool, args }) => tool === 'hdiutil' && args[0] === 'detach');
  const add = f.log.findIndex(({ tool, args }) => tool === 'pluginkit' && args[0] === '-a');
  assert.ok(detach > 0 && detach < add);
  assert.equal(f.log.filter(({ tool }) => tool === 'hdiutil').length, 2);
  assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'new');
  assert.match(await readFile(path.join(f.record, 'provider-query-2.parsed'), 'utf8'), /activeVersion=0\.4\.0/);
});

test('DMG upgrade ignores only the detached candidate record and verifies the installed copy', posix, async t => {
  const f = await fixture(t, 'dmg-cached-source');
  assert.equal(f.run.status, 0, f.run.stderr);
  assert.equal(f.log.filter(({ tool, args }) => tool === 'pluginkit' && args[0] === '-e').length, 1);
  for (const n of [1, 2]) {
    assert.match(await readFile(path.join(f.record, `provider-query-${n}.parsed`), 'utf8'),
      /exactInstalledRecords=1; activeRecords=1; activeVersion=0\.4\.0; detachedSourceRecords=1/);
  }
});

for (const scenario of ['dmg-unknown-source', 'dmg-source-only', 'dmg-foreign-cached', 'dmg-remounted']) {
  test(`${scenario} cannot authorize a registry refresh or election`, posix, async t => {
    const f = await fixture(t, scenario);
    assert.notEqual(f.run.status, 0);
    assert.ok(f.log.every(({ tool, args }) => tool !== 'pluginkit' || !['-e', '-r'].includes(args[0])));
    if (scenario === 'dmg-remounted') {
      const mount = await readFile(path.join(f.root, 'mounted-path.receipt'), 'utf8');
      assert.equal(await readFile(path.join(mount, 'unexpected-owner'), 'utf8'), 'keep');
    }
  });
}

test('a DMG detach failure leaves the old app in place and does not touch PlugInKit', posix, async t => {
  const f = await fixture(t, 'dmg-detach-fails');
  assert.notEqual(f.run.status, 0);
  assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'old');
  assert.ok(f.log.every(row => row.tool !== 'pluginkit'));
});

test('unverified new app is removed when there was no old app', posix, async t => {
  const f = await fixture(t, 'final-verify-no-old');
  assert.notEqual(f.run.status, 0); await assert.rejects(readFile(path.join(f.destination, 'build-id')), { code: 'ENOENT' });
});
test('a replaced destination is retained and the exact previous tree remains recoverable', posix, async t => {
  const f = await fixture(t, 'destination-replaced');
  assert.notEqual(f.run.status, 0); assert.equal(await readFile(path.join(f.destination, 'build-id'), 'utf8'), 'unknown');
  const temps = await readdir(path.join(f.root, 'tmp'));
  assert.equal(temps.length, 1);
  assert.equal(await readFile(path.join(f.root, 'tmp', temps[0], 'previous-QuickFile.app/build-id'), 'utf8'), 'old');
});
for (const scenario of ['provider-ambiguous', 'provider-stale', 'provider-stale-with-foreign', 'provider-mixed', 'provider-malformed-no-matches', 'provider-foreign-before-readd']) {
  test(`${scenario} refuses election without another add or provider selection`, posix, async t => {
    const f = await fixture(t, scenario); assert.notEqual(f.run.status, 0);
    const calls = f.log.filter(row => row.tool === 'pluginkit');
    assert.equal(calls.filter(row => row.args[0] === '-a').length, 1);
    assert.equal(calls.filter(row => row.args[0] === '-e' || row.args[0] === '-r').length, 0);
    assert.ok(calls.filter(row => row.args[0] === '-m').length <= 3);
    assert.match(await readFile(path.join(f.record, 'install-status.txt'), 'utf8'), /defaultHandlerChange=not-requested\nproviderRegistered=0\nproviderEnabled=0\nactualDispatch=unverified/);
  });
}

test('a stale active record after election fails the Quick Look receipt', posix, async t => {
  const f = await fixture(t, 'provider-stale-after-enable');
  assert.notEqual(f.run.status, 0);
  assert.equal(f.log.filter(row => row.tool === 'pluginkit' && row.args[0] === '-e').length, 1);
  assert.match(await readFile(path.join(f.record, 'install-status.txt'), 'utf8'), /providerRegistered=1\nproviderEnabled=0/);
});

for (const scenario of ['provider-no-matches-then-current', 'provider-stale-refresh', 'provider-stale-persistent', 'provider-missing']) {
  test(`${scenario} retries registration only at the verified install path`, posix, async t => {
    const f = await fixture(t, scenario);
    const calls = f.log.filter(row => row.tool === 'pluginkit');
    const appex = path.join(f.destination, 'Contents/PlugIns/QuickFileQuickLook.appex');
    assert.ok(calls.every(row => row.args[0] !== '-r'));
    assert.deepEqual(calls.filter(row => row.args[0] === '-a').map(row => row.args), [['-a', appex], ['-a', appex]]);
    assert.match(await readFile(path.join(f.record, 'provider-query-3.parsed'), 'utf8'),
      scenario.startsWith('provider-stale') ? /previous-version-at-install-path/ : /providerRecord=no-matches/);
    const elections = calls.filter(row => row.args[0] === '-e');
    const converged = ['provider-stale-refresh', 'provider-no-matches-then-current'].includes(scenario);
    if (converged) {
      assert.equal(f.run.status, 0, f.run.stderr);
      assert.equal(elections.length, 1);
      assert.match(await readFile(path.join(f.record, 'provider-query-5.parsed'), 'utf8'), /activeVersion=0\.4\.0/);
    } else {
      assert.notEqual(f.run.status, 0);
      assert.equal(elections.length, 0);
    }
    assert.equal(calls.filter(row => row.args[0] === '-m').length, 5);
  });
}

test('a provider that converges during the bounded wait needs no additional add', posix, async t => {
  const f = await fixture(t, 'provider-auto-converges');
  assert.equal(f.run.status, 0, f.run.stderr);
  const calls = f.log.filter(row => row.tool === 'pluginkit');
  assert.deepEqual(calls.map(row => row.args[0]), ['-a', '-m', '-m', '-m', '-e', '-m']);
});
