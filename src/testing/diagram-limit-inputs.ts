// Acceptance-only exact fixtures. These markers have no meaning to release engines.
export const AC46_STALL_SOURCE = '// FAST_FILE_AC46_STALL_ONCE_V1\ndigraph AcceptanceStall { a[label="Timeout recovery"]; a -> b; }';
export const AC46_SVG_BYTES_SOURCE = '// FAST_FILE_AC46_CONTROLLED_SVG_BYTES_V1\ndigraph AcceptanceSvgBytes { a -> b; }';
export const AC46_SVG_NODES_SOURCE = '// FAST_FILE_AC46_CONTROLLED_SVG_NODES_V1\ndigraph AcceptanceSvgNodes { a -> b; }';

const healthy = (label: string) => `digraph { a[label="${label}"]; a -> b; }`;
export const AC46_LIMIT_CASES = [
  { id: 'definition-bytes', title: 'Definition bytes', expected: 'definition', evidence: 'actual-input',
    source: 'digraph {a->b;}\n' + ('// bounded comment ' + 'x'.repeat(90) + '\n').repeat(300) },
  { id: 'definition-lines', title: 'Definition lines', expected: 'definition', evidence: 'actual-input',
    source: 'digraph {a->b;}\n' + '// line\n'.repeat(1000) },
  { id: 'model-items', title: 'Model items', expected: 'model', evidence: 'actual-parser-model',
    source: `digraph {${Array.from({ length: 201 }, (_, i) => `a${i}`).join(';')}}` },
  { id: 'model-edges', title: 'Model edges', expected: 'model', evidence: 'actual-parser-model',
    source: `digraph { {${Array.from({ length: 21 }, (_, i) => `a${i}`).join(';')}} -> {${Array.from({ length: 20 }, (_, i) => `b${i}`).join(';')}} }` },
  { id: 'svg-bytes', title: 'Controlled SVG bytes', expected: 'svg', evidence: 'controlled-fault-injection', source: AC46_SVG_BYTES_SOURCE },
  { id: 'svg-nodes', title: 'Controlled SVG nodes', expected: 'svg', evidence: 'controlled-fault-injection', source: AC46_SVG_NODES_SOURCE },
] as const;

export const AC46_BLOCKS = AC46_LIMIT_CASES.flatMap(item => [
  { ...item, healthy: false },
  { id: `${item.id}-healthy`, title: `${item.title} healthy`, expected: 'ready', evidence: 'actual-dot-layout',
    source: healthy(`Healthy ${item.id}`), healthy: true },
]);
export const AC46_LIMITS_MARKDOWN = '# Diagram limits AC46\n\n' + AC46_BLOCKS.map(item =>
  `## ${item.title}\n\nReadable text for ${item.id}.\n\n\`\`\`dot\n${item.source}\n\`\`\`\n`).join('\n');
export const AC46_TIMEOUT_MARKDOWN = '# DOT hard timeout AC46\n\n## Controlled worker stall\n\nReadable text remains during the worker task.\n\n'
  + `\`\`\`dot\n${AC46_STALL_SOURCE}\n\`\`\`\n\n## Healthy after timeout\n\n\`\`\`dot\n${healthy('Healthy after timeout')}\n\`\`\`\n`;
