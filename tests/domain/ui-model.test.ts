import { describe, expect, it } from 'vitest';
import { documentPathLabels } from '../../src/ui/document-labels';
import { register } from './helpers';

describe('same-name path labels', () => {
  it('shows the shortest distinct parent suffix only for duplicate filenames', () => {
    const entries = register(['a', 'b', 'c', 'unique']).documents.map((entry, index) => ({ ...entry,
      displayName: index < 3 ? 'readme.md' : 'unique.md',
      displayPath: ['/root/one/src/readme.md', '/root/two/src/readme.md', '/root/docs/readme.md', '/root/unique.md'][index],
    }));
    const labels = documentPathLabels(entries);
    expect(labels.get('a')).toBe('…/one/src');
    expect(labels.get('b')).toBe('…/two/src');
    expect(labels.get('c')).toBe('…/docs');
    expect(labels.has('unique')).toBe(false);
  });
});
