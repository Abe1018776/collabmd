import test from 'node:test';
import assert from 'node:assert/strict';

import { VisualBlockSourceModel } from '../../src/client/domain/visual-block-source-model.js';

// Fake editor nodes: a canonicalising serializer that rewrites `*em*` to `_em_` and `-` bullets
// to `*`, the kind of normalisation real Markdown serializers do.
function node(type, text) {
  // textContent: the visible text, without Markdown markers or escapes.
  const textContent = text.replace(/^[-*] /gmu, '').replace(/[*_\\]/gu, '');
  return { text, textContent, type };
}

function canonical(text) {
  return text
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/gu, '$1_$2_')
    .replace(/^- /gmu, '* ');
}

function createModel() {
  return new VisualBlockSourceModel({
    createRawNode: ({ kind, source }) => node(`raw:${kind}`, source),
    parseBlock: (text) => [node('block', text)],
    serializeNode: (value) => (value.type.startsWith('raw:') ? value.text : canonical(value.text)),
  });
}

function edit(nodes, index, text) {
  const next = [...nodes];
  next[index] = node('block', text);
  return next;
}

test('load returns one node per block and keeps the text', () => {
  const model = createModel();
  const text = '# Title\n\nSome *words* here.\n\n- a\n- b\n';
  const nodes = model.load(text);
  assert.equal(nodes.length, 3);
  assert.equal(model.text, text);
  assert.equal(model.applyNodes(nodes), text, 'unchanged nodes must reproduce the file exactly');
});

test('raw blocks become raw nodes holding their exact source', () => {
  const model = createModel();
  const nodes = model.load('---\na: 1\n---\n\n```mermaid\ngraph TD\n```\n\npara');
  assert.deepEqual(nodes.map((value) => value.type), ['raw:frontmatter', 'raw:diagram', 'block']);
  assert.equal(nodes[1].text, '```mermaid\ngraph TD\n```');
});

test('editing one block patches only that block, keeping its original markers', () => {
  const model = createModel();
  const text = 'Intro with *stars*.\n\n\n- one\n- two\n\nOutro *x*\n';
  const nodes = model.load(text);
  // The editor's node holds canonical content; the user typed " three" into the list.
  const next = edit(nodes, 1, '* one\n* two three');
  assert.equal(model.applyNodes(next), 'Intro with *stars*.\n\n\n- one\n- two three\n\nOutro *x*\n');
});

test('patch-through falls back to canonical text for that block only when it cannot apply cleanly', () => {
  const model = new VisualBlockSourceModel({
    createRawNode: ({ kind, source }) => node(`raw:${kind}`, source),
    parseBlock: (text) => [node('block', text)],
    // Serializer that cannot be mapped back onto the source.
    serializeNode: (value) => value.text.toUpperCase(),
  });
  const nodes = model.load('keep me\n\nchange me\n');
  const result = model.applyNodes(edit(nodes, 1, 'changed'));
  assert.equal(result, 'keep me\n\nCHANGED\n');
});

test('splitting a block with Enter keeps neighbours and inserts a blank line', () => {
  const model = createModel();
  const nodes = model.load('A *b* c d\nnext\n\n# H\n');
  const next = [node('block', 'A _b_ c'), node('block', 'd\nnext'), nodes[1]];
  assert.equal(model.applyNodes(next), 'A *b* c\n\nd\nnext\n\n# H\n');
});

test('new trailing empty blocks are ignored, so normalisation never writes', () => {
  const model = createModel();
  const text = 'only\n';
  const nodes = model.load(text);
  assert.equal(model.applyNodes([...nodes, node('block', '')]), text);
});

test('deleting and moving blocks keeps the remaining bytes', () => {
  const model = createModel();
  const nodes = model.load('one *1*\n\ntwo *2*\n\n\nthree *3*\n');
  assert.equal(model.applyNodes([nodes[0], nodes[2]]), 'one *1*\n\n\nthree *3*\n');
  const reloaded = model.load('one *1*\n\ntwo *2*\n\n\nthree *3*\n');
  assert.equal(model.applyNodes([reloaded[2], reloaded[0], reloaded[1]]), 'three *3*\n\none *1*\n\ntwo *2*\n');
});

test('nodes re-created with the same content (plugin normalisation) keep their text', () => {
  const model = createModel();
  const text = '# A *x*\n\npara\n\n# B *y*\n';
  const nodes = model.load(text);
  const recreated = nodes.map((value) => node(value.type, canonical(value.text)));
  recreated[1] = node('block', 'para more');
  assert.equal(model.applyNodes(recreated), '# A *x*\n\npara more\n\n# B *y*\n');
});

test('a single-newline separator is kept only while the same block precedes it', () => {
  const model = createModel();
  const nodes = model.load('# H\npara\n');
  assert.equal(model.applyNodes([nodes[1], nodes[0]]), 'para\n\n# H\n');
});

test('reconcileText reuses nodes whose source is unchanged', () => {
  const model = createModel();
  const nodes = model.load('one\n\ntwo\n\nthree\n');
  const next = model.reconcileText('one\n\ntwo (agent)\n\nthree\n\nfour\n');
  assert.equal(next[0], nodes[0]);
  assert.notEqual(next[1], nodes[1]);
  assert.equal(next[2], nodes[2]);
  assert.equal(next.length, 4);
  assert.equal(model.text, 'one\n\ntwo (agent)\n\nthree\n\nfour\n');
  assert.equal(model.applyNodes(next), model.text);
});

// A serializer that escapes [[ only sometimes, like remark does depending on context.
function createFlakyEscapeModel() {
  let calls = 0;
  return new VisualBlockSourceModel({
    createRawNode: ({ kind, source }) => node(`raw:${kind}`, source),
    parseBlock: (text) => [node('block', text.replace(/\\\[/gu, '['))],
    serializeNode: (value) => {
      calls += 1;
      return calls % 2 === 0 ? value.text.replace(/\[\[/gu, '\\[\\[') : value.text;
    },
  });
}

test('unstable escaping in the serializer never leaks into the file', () => {
  const model = createFlakyEscapeModel();
  let nodes = model.load('See [[Start Here|link]].\n');
  let typed = 'See [[Start Here|link]].';
  for (const character of ' Hello') {
    typed += character;
    nodes = [node('block', typed)];
    model.applyNodes(nodes);
  }
  assert.equal(model.text, 'See [[Start Here|link]]. Hello\n');
});

test('an edit is mapped onto the original text even when its markers differ', () => {
  const model = createModel();
  const nodes = model.load('Start *a* middle *b* end\n');
  assert.equal(model.applyNodes(edit(nodes, 0, 'Start _a_ middle _b_ end!')), 'Start *a* middle *b* end!\n');
  const reloaded = model.load('Start *a* middle *b* end\n');
  assert.equal(model.applyNodes(edit(reloaded, 0, 'Start _a_ big middle _b_ end')), 'Start *a* big middle *b* end\n');
});
