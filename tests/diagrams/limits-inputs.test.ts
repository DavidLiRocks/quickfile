import { describe, expect, it } from 'vitest';
import { parseDot } from '../../src/renderers/diagrams/dot-model';
import { validateInput } from '../../src/renderers/diagrams/contracts';
import { AC46_LIMIT_CASES, AC46_STALL_SOURCE, AC46_SVG_BYTES_SOURCE, AC46_SVG_NODES_SOURCE } from '../../src/testing/diagram-limit-inputs';

describe('AC46 acceptance fixture truth', () => {
  it('crosses actual definition bytes and line limits separately with bounded line lengths', () => {
    const [bytes, lines] = AC46_LIMIT_CASES;
    expect(new TextEncoder().encode(bytes.source).length).toBeGreaterThan(32768);
    expect(bytes.source.split('\n').length).toBeLessThan(1000);
    expect(Math.max(...bytes.source.split('\n').map(line => line.length))).toBeLessThan(200);
    expect(new TextEncoder().encode(lines.source).length).toBeLessThan(32768);
    expect(lines.source.split('\n').length).toBeGreaterThan(1000);
    for (const source of [bytes.source, lines.source]) expect(() => validateInput(source)).toThrow('DIAGRAM_INPUT_LIMIT');
  });
  it('uses actual DOT parser models for 201 items and 420 expanded edges, not source token counts', () => {
    for (const item of AC46_LIMIT_CASES.slice(2, 4)) {
      expect(() => validateInput(item.source)).not.toThrow();
      expect(() => parseDot(item.source)).toThrow('DIAGRAM_MODEL_LIMIT');
    }
  });
  it('all fixed controlled markers still have a valid, within-budget actual DOT model', () => {
    for (const source of [AC46_STALL_SOURCE, AC46_SVG_BYTES_SOURCE, AC46_SVG_NODES_SOURCE]) {
      expect(parseDot(source)).toMatchObject({ diagramType: 'dot', itemCount: 2, edgeCount: 1 });
    }
    expect(AC46_LIMIT_CASES.slice(4).every(item => item.evidence === 'controlled-fault-injection')).toBe(true);
  });
});
