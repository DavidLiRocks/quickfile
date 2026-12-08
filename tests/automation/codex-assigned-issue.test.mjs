import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

function githubFixture() {
  const [command, path] = process.argv.slice(2);
  const repo = 'fixture/quickfile';
  const issue = { number: 17, state: 'open', title: 'Update both documents',
    body: 'Update first.txt and second.txt using [input](https://github.com/user-attachments/files/123/input.txt)',
    html_url: `https://github.example/${repo}/issues/17`, assignees: [{ login: 'fixture' }] };
  if (command === 'repo') console.log(JSON.stringify({ nameWithOwner: repo, defaultBranchRef: { name: 'main' } }));
  else if (path.includes('/actions/workflows/')) {
    const id = Number(process.env.FIXTURE_RUN_ID);
    console.log(JSON.stringify([{ workflow_runs: [{ id, display_title: 'Codex issue #17', event: id === 42 ? 'issues' : 'workflow_dispatch',
      head_branch: 'main', path: '.github/workflows/codex-assigned-issue.yml', head_repository: { full_name: repo } }] }]));
  } else if (path.endsWith('/issues/17')) console.log(JSON.stringify(issue));
  else if (path.endsWith('/pulls')) console.log('[]');
  else if (command === 'pr' && process.argv.includes('--draft')) console.log(`https://github.example/${repo}/pull/1`);
  else throw new Error(`Unexpected gh command ${command} ${path}`);
}

function codexFixture({ appendFileSync, readFileSync, writeFileSync, createInterface, join, assert }) {
  const events = process.env.FIXTURE_EVENTS;
  const send = (message) => console.log(JSON.stringify(message));
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    const reply = (result = {}) => send({ id, result });
    if (method === 'initialized') return;
    if (method === 'thread/start') {
      assert.equal(params.projectId, 'fixture-project');
      assert.equal(params.permissions, ':danger-full-access');
      const threadId = params.cwd.match(/assigned-fixture--quickfile-(issue-17(?:-task-\d+)?)\/repository$/)?.[1];
      assert.equal(params.cwd, join(process.env.CODEX_HOME, 'worktrees', `assigned-fixture--quickfile-${threadId}`, 'repository'));
      assert.throws(() => readFileSync(join(params.cwd, '.codex/config.toml')), { code: 'ENOENT' });
      appendFileSync(events, `start ${threadId}\n`);
      reply({ thread: { id: threadId } });
    } else if (method === 'project/list') {
      reply({ data: [{ id: 'fixture-project', roots: [{ path: process.env.FIXTURE_REPOSITORY }] }] });
    } else if (method === 'thread/read') {
      reply({ thread: { status: { type: 'notLoaded' } } });
    } else if (method === 'turn/start') {
      const { threadId, input } = params;
      assert.equal(params.outputSchema, undefined);
      const reportPath = input[0].text.match(/to (\.cache\/issue-reports\/[\w-]+\.json) with/)?.[1];
      assert.ok(reportPath);
      const cwd = join(process.env.CODEX_HOME, 'worktrees', `assigned-fixture--quickfile-${threadId}`, 'repository');
      assert.equal(readFileSync(join(cwd, '.cache/issue-inputs/123-input.txt'), 'utf8'), 'Issue input\n');
      const integration = input[0].text.includes('commits are in this worktree');
      appendFileSync(events, `turn ${threadId}${integration ? ' integration' : ''}\n`);
      const turn = { id: `turn-${id}`, status: 'inProgress' };
      reply({ turn });
      send({ method: 'turn/started', params: { threadId, turn } });
      const report = { status: 'ready', change: 'Updated the documents', validation: 'Verified the contents' };
      if (threadId.endsWith('task-1')) {
        writeFileSync(join(cwd, 'first.txt'), 'first\n');
      } else if (threadId.endsWith('task-2')) {
        if (process.env.FIXTURE_TASK === 'pause') return;
        assert.equal(readFileSync(join(cwd, 'first.txt'), 'utf8'), 'first\n');
        if (process.env.FIXTURE_TASK === 'block') {
          report.status = 'blocked';
          report.change = 'Task needs another assignment';
        } else {
          writeFileSync(join(cwd, 'second.txt'), 'second\n');
        }
      } else if (integration) {
        assert.equal(readFileSync(join(cwd, 'first.txt'), 'utf8'), 'first\n');
        assert.equal(readFileSync(join(cwd, 'second.txt'), 'utf8'), 'second\n');
      } else {
        report.status = 'split';
        report.tasks = [{ title: 'First document', scope: 'Update first.txt' }, { title: 'Second document', scope: 'Update second.txt' }];
      }
      writeFileSync(join(cwd, reportPath), JSON.stringify(report));
      send({ method: 'item/completed', params: { threadId, turnId: turn.id,
        item: { type: 'agentMessage', phase: 'final_answer', text: 'The issue work is ready for review.' } } });
      send({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } });
    } else if (method === 'thread/unsubscribe') {
      appendFileSync(events, `release ${params.threadId}\n`);
      reply({ status: 'unsubscribed' });
    } else if (method === 'thread/resume') {
      assert.equal(params.permissions, undefined);
      reply();
    } else if (['initialize', 'thread/name/set'].includes(method)) reply();
    else throw new Error(`Unexpected Codex method ${method}`);
  });
}

test('resumes reassigned tasks in their existing chats and integrates the issue without attachments in the PR', {
  timeout: 30_000,
  skip: process.platform === 'win32' && 'requires POSIX executable fixtures',
}, async (t) => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'quickfile-issue-test-'));
  const repository = join(directory, 'repository');
  const remote = join(directory, 'remote.git');
  const state = join(directory, 'state');
  const events = join(directory, 'events');
  const env = { ...process.env, PATH: `${directory}:${process.env.PATH}`, CODEX_BIN: join(directory, 'codex'),
    CODEX_HOME: join(directory, 'codex-home'), CODEX_ISSUE_ASSIGNEE: 'fixture', CODEX_ISSUE_PROBE: '',
    FIXTURE_REPOSITORY: repository, FIXTURE_EVENTS: events,
    GIT_AUTHOR_NAME: 'Fixture', GIT_COMMITTER_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
  const children = [];
  async function stop(child) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  }
  t.after(async () => {
    for (const child of children) await stop(child);
    await rm(directory, { recursive: true, force: true });
  });

  const receiver = fileURLToPath(new URL('../../.github/codex-assigned-issue.mjs', import.meta.url));
  const run = (task, runId = '42') => {
    const child = spawn(process.execPath, [receiver, repository, state], { env: { ...env, FIXTURE_TASK: task, FIXTURE_RUN_ID: runId } });
    children.push(child);
    const output = { text: '' };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output.text += chunk; });
    return { child, output };
  };
  const git = (...args) => execFileSync('git', args, { cwd: repository, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  await mkdir(repository);
  await writeFile(events, '');
  await writeFile(join(directory, 'gh'), `#!/usr/bin/env node\n(${githubFixture})();\n`, { mode: 0o755 });
  await writeFile(join(directory, 'curl'), `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
assert.equal(process.argv.at(-1), 'https://github.com/user-attachments/files/123/input.txt');
writeFileSync(process.argv[process.argv.indexOf('--output') + 1], 'Issue input\\n');\n`, { mode: 0o755 });
  await writeFile(env.CODEX_BIN, `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import assert from 'node:assert/strict';
(${codexFixture})({ appendFileSync, readFileSync, writeFileSync, createInterface, join, assert });\n`, { mode: 0o755 });
  git('init', '-b', 'main');
  await writeFile(join(repository, '.gitignore'), '.cache/\n');
  git('add', '.gitignore');
  git('commit', '-m', 'Baseline');
  git('clone', '--bare', repository, remote);
  git('remote', 'add', 'origin', remote);

  async function waitFor(run, predicate) {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await predicate()) return;
      assert.equal(run.child.exitCode, null, run.output.text);
      await delay(100);
    }
    assert.fail(`Receiver did not reach the expected stage.\n${run.output.text}`);
  }

  const first = run('pause');
  await waitFor(first, async () => (await readFile(events, 'utf8')).includes('turn issue-17-task-2'));
  await stop(first.child);
  const queue = new DatabaseSync(join(state, 'issues.sqlite'));
  const plan = JSON.parse(queue.prepare('SELECT plan FROM issue_plans WHERE number=17').get().plan);
  assert.equal(queue.prepare('SELECT permission_profile FROM issues WHERE number=17').get().permission_profile, ':danger-full-access');
  assert.equal(plan.tasks[1].permissionProfile, ':danger-full-access');
  queue.exec('UPDATE issues SET permission_profile=NULL WHERE number=17');
  queue.close();
  const configPath = (suffix) => join(env.CODEX_HOME, 'worktrees', `assigned-fixture--quickfile-issue-17${suffix}`, 'repository', '.codex/config.toml');
  const second = run('block');
  await waitFor(second, async () => (await readFile(events, 'utf8')).includes('release issue-17\n'));
  assert.match(second.output.text, /needs review in Codex/);
  assert.match(await readFile(configPath(''), 'utf8'), /default_permissions = "assigned-issue"/);
  await assert.rejects(readFile(configPath('-task-2')), { code: 'ENOENT' });
  await stop(second.child);
  const third = run('finish', '43');
  await waitFor(third, () => third.output.text.includes('draft pull request'));
  await waitFor(third, async () => (await readFile(events, 'utf8')).split('release issue-17\n').length === 3);

  assert.deepEqual((await readFile(events, 'utf8')).trim().split('\n'), [
    'start issue-17', 'turn issue-17', 'start issue-17-task-1', 'turn issue-17-task-1', 'release issue-17-task-1',
    'start issue-17-task-2', 'turn issue-17-task-2', 'turn issue-17-task-2', 'release issue-17-task-2', 'release issue-17',
    'turn issue-17-task-2', 'release issue-17-task-2', 'turn issue-17 integration', 'release issue-17',
  ]);
  const head = 'refs/heads/codex/assigned-issue-17';
  assert.equal(git('--git-dir', remote, 'show', `${head}:first.txt`), 'first\n');
  assert.equal(git('--git-dir', remote, 'show', `${head}:second.txt`), 'second\n');
  assert.equal(git('--git-dir', remote, 'ls-tree', '-r', '--name-only', head), '.gitignore\nfirst.txt\nsecond.txt\n');
  await waitFor(third, async () => (await readFile(join(state, 'chats.md'), 'utf8')).includes('Draft PR'));
  const index = await readFile(join(state, 'chats.md'), 'utf8');
  assert.match(index, /codex:\/\/threads\/issue-17\)/);
  assert.match(index, /codex:\/\/threads\/issue-17-task-1\)/);
  assert.match(index, /codex:\/\/threads\/issue-17-task-2\)/);
});
