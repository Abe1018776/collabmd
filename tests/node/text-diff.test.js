import test from 'node:test';
import assert from 'node:assert/strict';

import { applyTextChange, computeTextChange } from '../../src/client/domain/text-diff.js';

test('computeTextChange returns null for identical text', () => {
  assert.equal(computeTextChange('same', 'same'), null);
});

test('computeTextChange finds a single inserted word', () => {
  const change = computeTextChange('Hello world', 'Hello brave world');
  assert.deepEqual(change, { from: 6, to: 6, insert: 'brave ' });
});

test('computeTextChange finds deletions and replacements', () => {
  assert.deepEqual(computeTextChange('abcdef', 'abef'), { from: 2, to: 4, insert: '' });
  assert.deepEqual(computeTextChange('# Title\n', '## Title\n'), { from: 1, to: 1, insert: '#' });
});

test('computeTextChange does not split surrogate pairs or overlap prefix and suffix', () => {
  const change = computeTextChange('a😀b', 'a😁b');
  assert.deepEqual(change, { from: 1, to: 3, insert: '😁' });
  assert.deepEqual(computeTextChange('aaa', 'aaaa'), { from: 3, to: 3, insert: 'a' });
});

test('applyTextChange round-trips computeTextChange', () => {
  const pairs = [
    ['', 'new'],
    ['old', ''],
    ['שלום עולם', 'שלום גדול עולם'],
    ['line one\n\nline two\n', 'line one\n\nline 2\n'],
  ];
  for (const [before, after] of pairs) {
    assert.equal(applyTextChange(before, computeTextChange(before, after)), after);
  }
});
