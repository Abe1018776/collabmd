import { afterEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';

import { computeTextChange } from '../../src/client/domain/text-diff.js';
import { VisualMarkdownEditor } from '../../src/client/infrastructure/visual-editor/visual-markdown-editor.js';

const fixtureFiles = {
  ...import.meta.glob('../../test-vault/**/*.md', { eager: true, import: 'default', query: '?raw' }),
  // A local copy of a real vault (never committed) widens the round-trip check when present.
  ...import.meta.glob('../../.tmp/real-vault/**/*.md', { eager: true, import: 'default', query: '?raw' }),
};

const SAMPLE = [
  '---',
  'title: Plan',
  '---',
  '',
  '# Kohn *Docs*',
  '',
  'Intro with _underscores_, [[Wiki Link|alias]] and a [link](https://example.com).',
  '',
  '',
  '- first',
  '- second',
  '  - nested',
  '',
  '- [ ] open task',
  '- [x] done task',
  '',
  '| Name | Value |',
  '|:-----|------:|',
  '| a    |     1 |',
  '',
  '```mermaid',
  'graph TD; A-->B',
  '```',
  '',
  'שלום עולם, *טקסט* בעברית.',
  '',
].join('\n');

let editors = [];

async function mountEditor(text) {
  const container = document.createElement('div');
  document.body.append(container);
  const ydoc = new Y.Doc();
  const ytext = ydoc.getText('codemirror');
  ytext.insert(0, text);
  const updates = [];
  ydoc.on('update', (update) => updates.push(update));
  const editor = new VisualMarkdownEditor({ container, ytext });
  await editor.mount();
  editors.push(editor);
  return { container, editor, updates, ydoc, ytext };
}

/** Position at the end of the first textblock inside the top-level node at `index`. */
function endOfFirstTextblock(doc, index) {
  let offset = 0;
  for (let i = 0; i < index; i += 1) {
    offset += doc.child(i).nodeSize;
  }
  let found = -1;
  doc.child(index).descendants((node, pos) => {
    if (found >= 0) {
      return false;
    }
    if (node.isTextblock) {
      found = offset + 1 + pos + 1 + node.content.size;
      return false;
    }
    return true;
  });
  if (found < 0 && doc.child(index).isTextblock) {
    found = offset + 1 + doc.child(index).content.size;
  }
  return found;
}

function typeAt(editor, pos, text) {
  editor.handleUserInput();
  const { view } = editor;
  view.dispatch(view.state.tr.insertText(text, pos));
}

afterEach(async () => {
  await Promise.all(editors.map((editor) => editor.destroy()));
  editors = [];
  document.body.innerHTML = '';
});

describe('VisualMarkdownEditor', () => {
  it('opening a document writes nothing to the shared text', async () => {
    const { updates, ytext, container } = await mountEditor(SAMPLE);
    expect(ytext.toString()).toBe(SAMPLE);
    expect(updates).toHaveLength(0);
    expect(container.querySelector('h1')?.textContent).toContain('Kohn');
    expect(container.querySelectorAll('[data-collabmd-raw-block]')).toHaveLength(2);
  });

  it('typing one word changes only that word in the Markdown', async () => {
    const { editor, ytext } = await mountEditor(SAMPLE);
    const listIndex = editor.model.nodes.findIndex((node) => node.type.name === 'bullet_list');
    typeAt(editor, endOfFirstTextblock(editor.view.state.doc, listIndex), ' item');
    expect(ytext.toString()).toBe(SAMPLE.replace('- first\n', '- first item\n'));
  });

  it('shows wiki links as links, opens them on Ctrl+click and keeps their Markdown', async () => {
    const opened = [];
    const container = document.createElement('div');
    document.body.append(container);
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('codemirror');
    ytext.insert(0, 'See [[Rounds/Plan|the plan]] and [[Inbox]].\n');
    const editor = new VisualMarkdownEditor({ container, onOpenWikiLink: (target) => opened.push(target), ytext });
    await editor.mount();
    editors.push(editor);
    const links = [...container.querySelectorAll('.visual-wiki-link')];
    expect(links.map((link) => link.textContent)).toEqual(['the plan', 'Inbox']);
    links[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ctrlKey: true }));
    await userEvent.click(links[0], { modifiers: ['Control'] });
    expect(opened).toContain('Rounds/Plan');
    expect(ytext.toString()).toBe('See [[Rounds/Plan|the plan]] and [[Inbox]].\n');
  });

  it('real keyboard typing reaches the Y.Text and keeps the rest of the file', async () => {
    const { editor, ytext } = await mountEditor('# Title\n\nHello\n\n- [ ] task\n');
    const paragraph = editor.view.dom.querySelector('p');
    await userEvent.click(paragraph);
    const end = endOfFirstTextblock(editor.view.state.doc, 1);
    editor.view.dispatch(editor.view.state.tr.setSelection(
      editor.view.state.selection.constructor.near(editor.view.state.doc.resolve(end)),
    ));
    await userEvent.keyboard(' world');
    expect(ytext.toString()).toBe('# Title\n\nHello world\n\n- [ ] task\n');
  });

  it('typing key by key after a wiki link keeps the link text unescaped', async () => {
    const source = '# T\n\nSee [[Start Here - All Projects|link]].\n\n- one\n- two\n';
    const { editor, ytext } = await mountEditor(source);
    await userEvent.click(editor.view.dom.querySelector('p'));
    const end = endOfFirstTextblock(editor.view.state.doc, 1);
    editor.view.dispatch(editor.view.state.tr.setSelection(
      editor.view.state.selection.constructor.near(editor.view.state.doc.resolve(end)),
    ));
    await userEvent.keyboard(' Hello from Page view');
    expect(ytext.toString()).toBe(source.replace('link]].', 'link]]. Hello from Page view'));
  });

  it('adding and leaving a list item keeps the list markers', async () => {
    const source = '# T\n\n- one\n- two\n\nAfter\n';
    const { editor, ytext } = await mountEditor(source);
    let afterTwo = -1;
    editor.view.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === 'two') {
        afterTwo = pos + node.nodeSize;
      }
    });
    editor.view.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    editor.view.dispatch(editor.view.state.tr.setSelection(
      editor.view.state.selection.constructor.near(editor.view.state.doc.resolve(afterTwo)),
    ));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(editor.view.state.selection.from).toBe(afterTwo);
    await userEvent.keyboard('{Enter}');
    // Milkdown places the cursor in the new item on the next frame; people never type faster.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await userEvent.keyboard('three');
    expect(ytext.toString()).toBe('# T\n\n- one\n- two\n- three\n\nAfter\n');
  });

  it('formatting a word stays inside its block', async () => {
    const { editor, ytext } = await mountEditor('Alpha beta gamma\n\n* keep *this*\n');
    const { view } = editor;
    editor.handleUserInput();
    const strong = editor.schema.marks.strong;
    view.dispatch(view.state.tr.addMark(7, 11, strong.create()));
    expect(ytext.toString()).toBe('Alpha **beta** gamma\n\n* keep *this*\n');
  });

  it('shows remote and agent edits live without losing the local cursor', async () => {
    const { editor, ytext } = await mountEditor('First paragraph\n\nSecond paragraph\n');
    const { view } = editor;
    const cursor = endOfFirstTextblock(view.state.doc, 1) - 3;
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.near(view.state.doc.resolve(cursor))));
    ytext.doc.transact(() => ytext.insert(0, 'Agent line\n\n'), 'remote');
    expect(view.state.doc.childCount).toBe(3);
    expect(view.state.doc.child(0).textContent).toBe('Agent line');
    expect(view.state.doc.resolve(view.state.selection.from).parent.textContent).toBe('Second paragraph');
    expect(editor.markdown).toBe('Agent line\n\nFirst paragraph\n\nSecond paragraph\n');
  });

  it('concurrent local and remote edits both survive', async () => {
    const { editor, ytext } = await mountEditor('One\n\nTwo\n');
    const remoteDoc = new Y.Doc();
    Y.applyUpdate(remoteDoc, Y.encodeStateAsUpdate(ytext.doc));
    remoteDoc.getText('codemirror').insert(3, ' (remote)');
    typeAt(editor, endOfFirstTextblock(editor.view.state.doc, 1), ' (local)');
    Y.applyUpdate(ytext.doc, Y.encodeStateAsUpdate(remoteDoc), 'remote');
    expect(ytext.toString()).toBe('One (remote)\n\nTwo (local)\n');
    expect(editor.view.state.doc.child(0).textContent).toBe('One (remote)');
    expect(editor.view.state.doc.child(1).textContent).toBe('Two (local)');
  });

  it('round-trips every fixture and real-vault Markdown file with zero unintended diffs', async () => {
    const entries = Object.entries(fixtureFiles);
    expect(entries.length).toBeGreaterThan(0);
    const problems = [];
    let edits = 0;
    for (const [path, rawText] of entries) {
      const original = rawText.replace(/\r\n?/gu, '\n');
      const { editor, updates, ytext } = await mountEditor(original);
      if (ytext.toString() !== original || updates.length > 0) {
        problems.push(`${path}: opening changed the file`);
      }
      const marker = ' Zq9';
      for (let index = 0; index < editor.view.state.doc.childCount; index += 1) {
        const node = editor.view.state.doc.child(index);
        if (
          editor.model.offsetOf(node) < 0
          || ['code_block', 'collabmd_raw_block', 'table'].includes(node.type.name)
        ) {
          continue;
        }
        const pos = endOfFirstTextblock(editor.view.state.doc, index);
        if (pos < 0) {
          continue;
        }
        const before = ytext.toString();
        // Two separate edits, like two keystrokes: the second starts from already-patched text.
        typeAt(editor, pos, marker.slice(0, 2));
        typeAt(editor, pos + 2, marker.slice(2));
        const change = computeTextChange(before, ytext.toString());
        if (!change || change.insert !== marker || change.to !== change.from) {
          problems.push(`${path} block ${index} (${node.type.name}): ${JSON.stringify(change)}`);
        }
        editor.view.dispatch(editor.view.state.tr.delete(pos, pos + marker.length));
        if (ytext.toString() !== before) {
          problems.push(`${path} block ${index} (${node.type.name}): deleting the word did not restore the file`);
          break;
        }
        edits += 1;
      }
      await editor.destroy();
      editors = editors.filter((value) => value !== editor);
    }
    console.info(`[round-trip] ${entries.length} files, ${edits} single-word edits checked`);
    expect(problems).toEqual([]);
  }, 600_000);
});
