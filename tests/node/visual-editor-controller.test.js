import test from 'node:test';
import assert from 'node:assert/strict';

import { VisualEditorController } from '../../src/client/application/visual-editor-controller.js';

function createSession({ synced = true } = {}) {
  let resolveSync;
  const syncPromise = new Promise((resolve) => { resolveSync = resolve; });
  return {
    synced,
    ytext: { id: Symbol('ytext') },
    isInitialSyncComplete() { return this.synced; },
    markSynced() { this.synced = true; resolveSync(); },
    waitForInitialSync() { return this.synced ? Promise.resolve() : syncPromise; },
  };
}

function createHarness({ filePath = 'notes/plan.md', session = createSession(), view = 'visual' } = {}) {
  const state = { filePath, session, view };
  const created = [];
  class FakeEditor {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      created.push(this);
    }

    async mount() {}

    async destroy() {
      this.destroyed = true;
    }
  }
  const markdownRequests = [];
  const wikiLinks = [];
  const controller = new VisualEditorController({
    container: { id: 'visualEditorContainer' },
    getCurrentFilePath: () => state.filePath,
    getSession: () => state.session,
    getView: () => state.view,
    loadVisualEditor: async () => FakeEditor,
    onOpenWikiLink: (target) => wikiLinks.push(target),
    onRequestMarkdownView: (request) => markdownRequests.push(request),
  });
  return { controller, created, markdownRequests, state, wikiLinks };
}

test('mounts the visual editor for a synced Markdown session in Page view', async () => {
  const { controller, created, state } = createHarness();
  await controller.sync();
  assert.equal(created.length, 1);
  assert.equal(created[0].options.ytext, state.session.ytext);
});

test('does not mount for other views or non-Markdown files', async () => {
  const harness = createHarness({ view: 'split' });
  await harness.controller.sync();
  assert.equal(harness.created.length, 0);

  const diagram = createHarness({ filePath: 'flow.mmd' });
  await diagram.controller.sync();
  assert.equal(diagram.created.length, 0);
});

test('waits for initial sync before mounting', async () => {
  const session = createSession({ synced: false });
  const { controller, created } = createHarness({ session });
  await controller.sync();
  assert.equal(created.length, 0);
  session.markSynced();
  await session.waitForInitialSync();
  await controller.whenIdle();
  assert.equal(created.length, 1);
});

test('keeps the editor while switching views and replaces it when the file changes', async () => {
  const { controller, created, state } = createHarness();
  await controller.sync();
  state.view = 'editor';
  await controller.sync();
  assert.equal(created.length, 1);
  assert.equal(created[0].destroyed, false);

  state.session = createSession();
  state.filePath = 'notes/other.md';
  state.view = 'visual';
  await controller.sync();
  assert.equal(created.length, 2);
  assert.equal(created[0].destroyed, true);
});

test('destroys the editor when the session goes away', async () => {
  const { controller, created, state } = createHarness();
  await controller.sync();
  state.session = null;
  await controller.sync();
  assert.equal(created[0].destroyed, true);
});

test('forwards Markdown view requests from raw blocks', async () => {
  const { controller, created, markdownRequests } = createHarness();
  await controller.sync();
  created[0].options.onRequestMarkdownView({ line: 12 });
  assert.deepEqual(markdownRequests, [{ line: 12 }]);
});

test('forwards wiki-link opens from the visual editor', async () => {
  const { controller, created, wikiLinks } = createHarness();
  await controller.sync();
  created[0].options.onOpenWikiLink('Rounds/Plan');
  assert.deepEqual(wikiLinks, ['Rounds/Plan']);
});
