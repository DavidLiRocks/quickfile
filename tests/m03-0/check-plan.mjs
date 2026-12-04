import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
export function checkPlan() {
  const plan = JSON.parse(readFileSync('docs/0.3/implementation/plan.json', 'utf8'));
  const table = readFileSync('docs/0.3/implementation/10-delivery-plan.md', 'utf8');
  const tasks = new Map(plan.tasks.map(x => [x.id, x])); assert.equal(tasks.size, 46);
  const expected = new Map();
  for (const match of table.matchAll(/^\| (T03-\d{3}) \| [SML] \/ ([^|]+) \|/gm)) {
    const deps = new Set();
    const expanded = match[2].replace(/(\d{3})[–-](\d{3})/g, (_,a,b) => Array.from({ length: Number(b)-Number(a)+1 }, (_,i) => String(Number(a)+i).padStart(3,'0')).join('、'));
    for (const n of expanded.matchAll(/\d{3}/g)) deps.add(`T03-${n[0]}`);
    expected.set(match[1], [...deps].sort());
  }
  assert.equal(expected.size, 46, 'All 46 markdown task dependencies must be parsed');
  const visited = new Set(), pending = new Set();
  function visit(id) {
    assert.ok(tasks.has(id), `Unknown task ${id}`); if (visited.has(id)) return;
    assert.ok(!pending.has(id), `Dependency cycle at ${id}`); pending.add(id);
    for (const dep of tasks.get(id).dependsOn) visit(dep); pending.delete(id); visited.add(id);
  }
  for (const task of plan.tasks) {
    assert.deepEqual([...task.dependsOn].sort(), expected.get(task.id), `${task.id}: markdown / plan disagree`);
    assert.equal(new Set(task.dependsOn).size, task.dependsOn.length); visit(task.id);
    for (const [field, prefix, maximum] of [['requirements','F03-',12], ['acceptance','AC03-',66], ['performance','PERF03-',14]]) for (const id of task[field] ?? []) assert.ok(new RegExp(`^${prefix}\\d{2}$`).test(id) && Number(id.slice(prefix.length)) >= 1 && Number(id.slice(prefix.length)) <= maximum, `Invalid ${field}: ${id}`);
  }
  for (const [field,prefix,count] of [['requirements','F03-',12], ['acceptance','AC03-',66], ['performance','PERF03-',14]]) {
    const covered = new Set(plan.tasks.flatMap(t => t[field] ?? []));
    for (let n=1;n<=count;n++) assert.ok(covered.has(`${prefix}${String(n).padStart(2,'0')}`), `Unmapped ${field}: ${n}`);
  }
  for (const [task, deps] of Object.entries({ 'T03-015': ['T03-012','T03-013','T03-014'], 'T03-016': ['T03-006'], 'T03-025': ['T03-024'], 'T03-028': ['T03-025'], 'T03-043': ['T03-009','T03-012'], 'T03-044': ['T03-009'], 'T03-039': ['T03-004'] })) for (const dep of deps) assert.ok(tasks.get(task).dependsOn.includes(dep), `${task} must directly depend on ${dep}`);
  const ancestors = new Set(); function collect(id) { for (const dep of tasks.get(id).dependsOn) { if (!ancestors.has(dep)) { ancestors.add(dep); collect(dep); } } } collect('T03-046');
  for (const id of tasks.keys()) if (id !== 'T03-046') assert.ok(ancestors.has(id), `Required task outside release closure: ${id}`);
  return { tasks: tasks.size, ac: 66, requirements: 12, performance: 14, acyclic: true, markdownDependenciesMatch: true, status: 'planning-structure-only-no-feature-pass' };
}
console.log(JSON.stringify(checkPlan(),null,2));
