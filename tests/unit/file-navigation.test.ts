import { expect, test } from 'vitest';
import { FileNavigation } from '../../src/app/file-navigation';

test('revisiting the current file preserves forward history until a different file opens', () => {
  const history = new FileNavigation();
  for (const id of ['A', 'B', 'C']) history.visit(id);
  history.move(-1);
  history.visit('B');
  expect(history.target(-1)).toBe('A');
  expect(history.target(1)).toBe('C');
  history.visit('D');
  expect(history.target(1)).toBeUndefined();
  expect(history.target(-1)).toBe('B');
});

test('closing a file removes all visits, including adjacent duplicates on both sides', () => {
  const history = new FileNavigation();
  for (const id of ['A', 'B', 'C', 'B', 'C', 'B', 'D']) history.visit(id);
  history.move(-1);
  history.move(-1);
  history.move(-1);
  history.replace('C', null);
  expect(history.target(-1)).toBe('A');
  expect(history.target(1)).toBe('D');
  history.replace('B', null);
  history.visit('D');
  expect(history.target(-1)).toBe('A');
  expect(history.target(1)).toBeUndefined();
});

test('reselecting a document remaps visited IDs and skips merged entries', () => {
  const history = new FileNavigation();
  for (const id of ['A', 'B', 'C', 'B']) history.visit(id);
  history.replace('B', 'C');
  history.visit('C');
  expect(history.target(-1)).toBe('A');
  history.move(-1);
  expect(history.target(1)).toBe('C');
});

test('only the latest 100 back steps are retained', () => {
  const history = new FileNavigation();
  for (let i = 0; i <= 110; i++) history.visit(String(i));
  for (let i = 0; i < 100; i++) history.move(-1);
  expect(history.target(-1)).toBeUndefined();
  expect(history.target(1)).toBe('11');
});
