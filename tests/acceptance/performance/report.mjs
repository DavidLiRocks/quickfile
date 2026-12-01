import { readFile, writeFile } from 'node:fs/promises';
import { measurementPlan, summarizeTimings, summarizeRss } from './model.mjs';
const [mode, ...args] = process.argv.slice(2);
if (mode === 'plan') {
  const output = JSON.stringify(measurementPlan(), null, 2) + '\n';
  if (args[0]) await writeFile(args[0], output); else console.log(output);
} else if (mode === 'report') {
  const readRows = async file => file === '-' ? [] : (await readFile(file, 'utf8')).split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  if (args.length < 2) throw new Error('report timings.jsonl|- rss.jsonl|- [output.json]');
  const report = { schemaVersion: 1, timings: summarizeTimings(await readRows(args[0])), rss: summarizeRss(await readRows(args[1])) };
  const output = JSON.stringify(report, null, 2) + '\n';
  if (args[2]) await writeFile(args[2], output); else console.log(output);
} else throw new Error('Usage: report.mjs plan [output.json] | report timings.jsonl|- rss.jsonl|- [output.json]');
