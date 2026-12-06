import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  joinMarkdownSegments,
  segmentMarkdown,
} from '../../src/client/domain/markdown-block-segmenter.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function listMarkdownFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name.startsWith('.') ? [] : listMarkdownFiles(path);
    }
    return entry.name.endsWith('.md') ? [path] : [];
  }));
  return files.flat();
}

function kinds(text) {
  return segmentMarkdown(text).blocks.map((block) => (block.raw ? `raw:${block.kind}` : block.kind));
}

test('segments rejoin to the exact original text', () => {
  const samples = [
    '',
    '\n\n',
    '# Title',
    '# Title\nBody line one\nline two\n\n\n- a\n- b\n\n> quote\n',
    '  \n# Lead whitespace\n\n   \n',
    'para\n\n```js\nconst a = 1;\n\n\nconst b = 2;\n```\n\ntrailing',
  ];
  for (const sample of samples) {
    assert.equal(joinMarkdownSegments(segmentMarkdown(sample)), sample, JSON.stringify(sample));
  }
});

test('classifies ordinary blocks as editable', () => {
  assert.deepEqual(
    kinds('# H\n\npara\n\n- a\n- [ ] b\n\n1. one\n\n> q\n\n---\n\n```js\nx\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n'),
    ['heading', 'paragraph', 'bullet_list', 'ordered_list', 'blockquote', 'hr', 'fence', 'table'],
  );
});

test('keeps blocks the visual editor cannot round-trip as raw blocks', () => {
  const text = [
    '---',
    'title: Plan',
    '---',
    '',
    '<details>',
    '<summary>More</summary>',
    '',
    'hidden',
    '</details>',
    '',
    '```mermaid',
    'graph TD; A-->B',
    '```',
    '',
    '![[diagram.excalidraw]]',
    '',
    '$$',
    'x^2',
    '$$',
    '',
    '[ref]: https://example.com',
    '',
    '    indented code',
    '',
    'normal paragraph',
  ].join('\n');
  assert.deepEqual(kinds(text), [
    'raw:frontmatter',
    'raw:html',
    'raw:diagram',
    'raw:embed',
    'raw:math',
    'raw:unparsed',
    'raw:code',
    'paragraph',
  ]);
  assert.equal(joinMarkdownSegments(segmentMarkdown(text)), text);
});

test('block text excludes surrounding blank lines and separators keep them', () => {
  const segments = segmentMarkdown('\n# A\npara\n\n\n- x\n');
  assert.equal(segments.lead, '\n');
  assert.deepEqual(segments.blocks.map((block) => [block.sepBefore, block.text]), [
    ['', '# A'],
    ['\n', 'para'],
    ['\n\n\n', '- x'],
  ]);
  assert.equal(segments.trail, '\n');
});

test('every Markdown file in the fixture vault (and a local real-vault copy) rejoins exactly', async () => {
  const dirs = [resolve(rootDir, 'test-vault'), resolve(rootDir, '.tmp/real-vault')].filter(existsSync);
  const files = (await Promise.all(dirs.map(listMarkdownFiles))).flat();
  assert.ok(files.length > 0);
  for (const file of files) {
    const text = (await readFile(file, 'utf8')).replace(/\r\n?/g, '\n');
    assert.equal(joinMarkdownSegments(segmentMarkdown(text)), text, file);
  }
});
