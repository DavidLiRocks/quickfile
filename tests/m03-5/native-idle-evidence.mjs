// Test-only, at most two sequential evidence bundles; never a shipping API.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export function nativeIdleEvidence({ out, helper, readCoalition, fail }) {
  const children = new Set();
  let bound, baseline, bodyStamp, beforeDone = false, threshold, afterStarted = false, closed = false, task = Promise.resolve(), failure;
  const bundles = [];
  const stamp = body => JSON.stringify(['documentId', 'contentVersion', 'registrationId', 'bufferRevision', 'bodySha256'].map(key => body?.[key]));
  const save = (name, value) => writeFile(path.join(out, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  const fatal = error => { failure ??= error; fail(error); };
  const target = row => {
    const wc = row.members.filter(m => /\/com\.apple\.WebKit\.WebContent$/.test(m.command));
    if (wc.length !== 1) throw Error('Evidence requires one exact WebContent member');
    const identity = { rootPid: row.rootPid, rootStartNs: row.rootStartNs, coalition: row.resourceCoalition, wcPid: wc[0].pid, wcStartNs: wc[0].startNs };
    if (bound && JSON.stringify(identity) !== JSON.stringify(bound)) throw Error('Evidence process/birth/coalition changed');
    return { identity, wc: wc[0] };
  };
  async function execute(binary, args, timeout) {
    const began = new Date().toISOString();
    return new Promise((resolve, reject) => {
      if (closed) { reject(Error('Evidence disposed')); return; }
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      children.add(child); let stdout = '', stderr = '', timedOut = false, outputLimit = false;
      const terminate = () => { child.kill('SIGTERM'); killTimer = setTimeout(() => child.kill('SIGKILL'), 250); };
      let killTimer; const timer = setTimeout(() => { timedOut = true; terminate(); }, timeout);
      const append = (kind, bytes) => {
        if (outputLimit) return;
        const available = 4 * 1024 * 1024 - Buffer.byteLength(stdout) - Buffer.byteLength(stderr);
        const part = bytes.subarray(0, Math.max(0, available));
        if (kind === 'out') stdout += part; else stderr += part;
        if (part.length !== bytes.length) { outputLimit = true; terminate(); }
      };
      child.stdout.on('data', b => append('out', b)); child.stderr.on('data', b => append('err', b));
      child.once('error', error => { clearTimeout(timer); clearTimeout(killTimer); children.delete(child); reject(error); });
      child.once('close', (code, signal) => { clearTimeout(timer); clearTimeout(killTimer); children.delete(child); resolve({ binary, args, began, ended: new Date().toISOString(), code, signal, timedOut, outputLimit, stdout, stderr }); });
    });
  }
  async function probe() {
    const result = await execute(helper, [String(bound.rootPid), bound.rootStartNs, String(bound.wcPid), bound.wcStartNs], 2000);
    let value; try { value = JSON.parse(result.stdout); } catch { /* Raw failure retained. */ }
    return { result, value };
  }
  async function bundle(label, reason, trigger) {
    if (closed || bundles.length >= 2) throw Error('Evidence bundle bound/disposal');
    const fresh = await readCoalition(); target(fresh);
    const item = { label, reason, trigger, startedAt: new Date().toISOString(), coalitionBefore: fresh, tools: [] };
    bundles.push(item);
    try {
      item.countersBefore = await probe();
      if (item.countersBefore.result.code !== 0 || !item.countersBefore.value?.records.every(r => r.identityVerified)) throw Error('Evidence native counter identity unavailable');
      for (const [name, binary, args, timeout] of [
        ['vmmap', '/usr/bin/vmmap', ['-summary', String(bound.wcPid)], 5000],
        ['stack', '/usr/bin/sample', [String(bound.wcPid), '1', '10', '-file', path.join(out, label + '-stack.txt')], 4000],
      ]) {
        target(await readCoalition());
        const result = await execute(binary, args, timeout);
        item.tools.push({ name, ...result });
        await save(label + '-' + name + '-stdout.txt', result.stdout);
        await save(label + '-' + name + '-stderr.txt', result.stderr);
        target(await readCoalition());
      }
      item.countersAfter = await probe();
      if (item.countersAfter.result.code !== 0 || !item.countersAfter.value?.records.every(r => r.identityVerified)) throw Error('Evidence post-tool identity unavailable');
      item.coalitionAfter = await readCoalition(); target(item.coalitionAfter);
    } catch (error) { item.error = String(error); throw error; }
    finally { item.finishedAt = new Date().toISOString(); await save(label + '-bundle.json', item); }
  }
  const scheduleAfter = () => {
    if (!beforeDone || !threshold || afterStarted || closed) return;
    afterStarted = true;
    task = task.then(() => bundle('after', 'WebContent RSS >= before +16MiB', threshold)).catch(fatal);
  };
  return {
    get activeWindow() { return bundles.find(b => !b.finishedAt)?.label ?? null; },
    async beginIdle(rows) {
      if (bound) throw Error('Duplicate idle evidence start');
      const last = rows.at(-1), body = last?.body?.observation.data, counter = last?.counter?.observation.data;
      if (!last?.result || !last.fdSetStable || !body?.visible || !body.focused || !counter?.visible || !counter.focused || counter.activeDocumentId !== body.documentId || counter.contentVersion !== body.contentVersion) throw Error('Evidence requires settled anchor context');
      bodyStamp = stamp(body);
      const anchor = [];
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        if (row.phase !== last.phase || row.error || !row.result || !row.fdSetStable || row.result.memberReadErrors || stamp(row.body?.observation.data) !== bodyStamp || row.result.rootPid !== last.result.rootPid || row.result.rootStartNs !== last.result.rootStartNs || row.result.resourceCoalition !== last.result.resourceCoalition || JSON.stringify(row.result.members.map(m => [m.pid,m.startNs]).sort()) !== JSON.stringify(last.result.members.map(m => [m.pid,m.startNs]).sort())) break;
        anchor.unshift(row);
      }
      if (anchor.length < 3 || BigInt(last.observerStartNs) - BigInt(anchor[0].observerStartNs) < 5_000_000_000n) throw Error('Evidence anchor lacks continuous settled range');
      const fresh = await readCoalition(); bound = target(fresh).identity; baseline = target(fresh).wc.rssBytes;
      await save('idle-evidence-start.json', { bound, baselineWebContentBytes: baseline, beforeAnchor: last, continuousAnchorPoints: anchor.length, fresh, thresholdBytes: 16 * 1024 * 1024, scope: 'diagnostic;no GC;sequential non-atomic native counter/tool envelopes;not performance samples' });
      task = bundle('before', 'idle entry after existing10s settled anchor', last).then(() => { beforeDone = true; scheduleAfter(); }).catch(fatal);
      await task; if (failure) throw failure;
    },
    observe(row) {
      if (!bound || closed || !row.result) return;
      try {
        const current = target(row.result);
        const body = row.body?.observation.data, counter = row.counter?.observation.data;
        if (stamp(body) !== bodyStamp || !body?.visible || !body.focused || !counter?.visible || !counter.focused || counter.activeDocumentId !== body.documentId || counter.contentVersion !== body.contentVersion) throw Error('Evidence visible/current context lost');
        if (BigInt(row.result.observedAtNs) - BigInt(row.counter.machAbsoluteNs) > 3_000_000_000n) throw Error('Evidence active counter stale');
        if (!threshold && current.wc.rssBytes - baseline >= 16 * 1024 * 1024) { threshold = row; scheduleAfter(); }
      } catch (error) { fatal(error); }
    },
    async finishIdle(lastRow) {
      if (failure) throw failure;
      if (!afterStarted) { afterStarted = true; task = task.then(() => bundle('after', threshold ? 'threshold observed during before bundle' : 'idle60 ended;threshold not reproduced', threshold ?? lastRow)).catch(fatal); }
      await task; if (failure) throw failure;
      await save('idle-evidence-result.json', { bound, baselineWebContentBytes: baseline, thresholdReproduced: !!threshold, bundles: bundles.length, noPublicParseHitCounter: true, scope: 'diagnostic overhead included;no P95/RSS acceptance or causal inference' });
    },
    async dispose() {
      closed = true;
      for (const child of children) child.kill('SIGTERM');
      await task;
    },
  };
}
