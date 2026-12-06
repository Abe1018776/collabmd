import { Crepe } from '@milkdown/crepe';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';
import {
  editorViewCtx,
  parserCtx,
  remarkStringifyOptionsCtx,
  schemaCtx,
  serializerCtx,
} from '@milkdown/kit/core';
import { linkSchema } from '@milkdown/kit/preset/commonmark';
import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { $node, $prose } from '@milkdown/kit/utils';

import { computeTextChange } from '../../domain/text-diff.js';
import { VisualBlockSourceModel } from '../../domain/visual-block-source-model.js';
import { createWikiLinkPlugin } from './wiki-link-decorations.js';

export const RAW_BLOCK_NODE = 'collabmd_raw_block';
const BRIDGE_ORIGIN = Symbol('collabmd-visual-editor');
const USER_INPUT_EVENTS = ['beforeinput', 'drop', 'keydown', 'paste'];

const RAW_BLOCK_LABELS = {
  code: 'Code block',
  diagram: 'Diagram',
  embed: 'Embed',
  frontmatter: 'Properties',
  html: 'HTML',
  math: 'Math',
  unparsed: 'Markdown',
};

// Blocks the visual editor must not re-serialize: shown as a card, kept byte-for-byte.
const rawBlockNode = $node(RAW_BLOCK_NODE, () => ({
  atom: true,
  attrs: {
    kind: { default: 'unparsed' },
    source: { default: '' },
  },
  draggable: true,
  group: 'block',
  isolating: true,
  parseDOM: [{
    getAttrs: (dom) => ({
      kind: dom.getAttribute('data-kind') || 'unparsed',
      source: dom.getAttribute('data-source') ?? dom.textContent ?? '',
    }),
    tag: 'div[data-collabmd-raw-block]',
  }],
  parseMarkdown: {
    match: () => false,
    runner: () => {},
  },
  selectable: true,
  toDOM: (node) => [
    'div',
    {
      class: 'visual-raw-block',
      'data-collabmd-raw-block': '',
      'data-kind': node.attrs.kind,
      'data-source': node.attrs.source,
    },
    ['div', { class: 'visual-raw-block-header', contenteditable: 'false' },
      ['span', { class: 'visual-raw-block-label' }, RAW_BLOCK_LABELS[node.attrs.kind] || RAW_BLOCK_LABELS.unparsed],
      ['button', { class: 'visual-raw-block-edit', 'data-visual-raw-edit': '', type: 'button' }, 'Edit in Markdown']],
    ['pre', { class: 'visual-raw-block-source', contenteditable: 'false', dir: 'auto' }, node.attrs.source],
  ],
  toMarkdown: {
    match: (node) => node.type.name === RAW_BLOCK_NODE,
    runner: (state, node) => {
      state.addNode('html', undefined, node.attrs.source);
    },
  },
}));

// Typing right after a link should not extend it (as in Notion and Google Docs).
const nonInclusiveLink = linkSchema.extendSchema((previous) => (ctx) => ({
  ...previous(ctx),
  inclusive: false,
}));

function childrenOf(doc) {
  const nodes = [];
  doc.forEach((child) => nodes.push(child));
  return nodes;
}

/**
 * Notion-style editor for one Markdown file, bound to the file's collaborative Y.Text.
 * The Y.Text stays the source of truth: local edits become minimal text changes, and
 * remote changes are re-rendered only where the Markdown changed.
 */
export class VisualMarkdownEditor {
  constructor({
    container,
    onError = (error) => console.error('[visual-editor]', error),
    onOpenWikiLink = () => {},
    onRequestMarkdownView = () => {},
    placeholder = 'Type / for commands',
    uploadImage = null,
    ytext,
  }) {
    this.container = container;
    this.onError = onError;
    this.onOpenWikiLink = onOpenWikiLink;
    this.onRequestMarkdownView = onRequestMarkdownView;
    this.placeholder = placeholder;
    this.uploadImage = uploadImage;
    this.ytext = ytext;
    this.crepe = null;
    this.view = null;
    this.model = null;
    this.applyingRemote = false;
    this.userInteracted = false;
    this.destroyed = false;
    this.handleYTextChange = this.handleYTextChange.bind(this);
    this.handleUserInput = this.handleUserInput.bind(this);
    this.handleContainerClick = this.handleContainerClick.bind(this);
  }

  async mount() {
    const rejectUpload = async () => {
      throw new Error('Image upload is not available in the Page view yet. Use the Markdown view.');
    };
    const onUpload = this.uploadImage || rejectUpload;
    this.crepe = new Crepe({
      defaultValue: '',
      featureConfigs: {
        [Crepe.Feature.Cursor]: { virtual: false },
        [Crepe.Feature.ImageBlock]: { blockOnUpload: onUpload, inlineOnUpload: onUpload, onUpload },
        [Crepe.Feature.Placeholder]: { mode: 'block', text: this.placeholder },
      },
      features: {
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.Latex]: false,
        [Crepe.Feature.TopBar]: false,
      },
      root: this.container,
    });

    const bridgePlugin = $prose(() => new Plugin({
      key: new PluginKey('collabmd-visual-bridge'),
      view: () => ({
        update: (view, previousState) => {
          if (!this.applyingRemote && view.state.doc !== previousState.doc) {
            this.handleLocalChange();
          }
        },
      }),
    }));
    const wikiLinkPlugin = $prose(() => createWikiLinkPlugin({
      onOpenWikiLink: (target) => this.onOpenWikiLink(target),
    }));
    this.crepe.editor.use(rawBlockNode).use(nonInclusiveLink).use(wikiLinkPlugin).use(bridgePlugin);
    // New list items use "-" like most Markdown files (remark's default is "*").
    this.crepe.editor.config((ctx) => {
      ctx.update(remarkStringifyOptionsCtx, (options) => ({ ...options, bullet: '-' }));
    });
    await this.crepe.create();
    if (this.destroyed) {
      await this.crepe.destroy();
      return;
    }

    this.crepe.editor.action((ctx) => {
      const parser = ctx.get(parserCtx);
      const serializer = ctx.get(serializerCtx);
      const schema = ctx.get(schemaCtx);
      this.view = ctx.get(editorViewCtx);
      this.schema = schema;
      this.model = new VisualBlockSourceModel({
        createRawNode: ({ kind, source }) => schema.nodes[RAW_BLOCK_NODE].create({ kind, source }),
        parseBlock: (text) => {
          try {
            return childrenOf(parser(text));
          } catch {
            return [];
          }
        },
        serializeNode: (node) => {
          if (node.type.name === RAW_BLOCK_NODE) {
            return node.attrs.source;
          }
          return serializer(schema.topNodeType.create(null, node)).replace(/\n+$/u, '');
        },
      });
    });

    this.model.load(this.ytext.toString());
    this.renderModel();

    this.ytext.observe(this.handleYTextChange);
    for (const type of USER_INPUT_EVENTS) {
      this.container.addEventListener(type, this.handleUserInput, true);
    }
    this.container.addEventListener('click', this.handleContainerClick);
  }

  get markdown() {
    return this.model?.text ?? '';
  }

  focus() {
    this.view?.focus();
  }

  handleUserInput() {
    this.userInteracted = true;
  }

  handleContainerClick(event) {
    const button = event.target.closest?.('[data-visual-raw-edit]');
    if (!button || !this.view) {
      return;
    }
    event.preventDefault();
    const blockElement = button.closest('[data-collabmd-raw-block]');
    let line = 1;
    try {
      const pos = this.view.posAtDOM(blockElement, 0);
      const node = this.view.state.doc.resolve(pos).nodeAfter
        ?? this.view.state.doc.nodeAt(Math.max(0, pos - 1));
      const offset = node ? this.model.offsetOf(node) : -1;
      if (offset >= 0) {
        line = this.model.text.slice(0, offset).split('\n').length;
      }
    } catch {
      // Fall back to the top of the file.
    }
    this.onRequestMarkdownView({ line });
  }

  handleLocalChange() {
    if (!this.model) {
      return;
    }
    const previousText = this.model.text;
    const nextText = this.model.applyNodes(childrenOf(this.view.state.doc));
    if (nextText === previousText) {
      return;
    }
    const currentText = this.ytext.toString();
    if (!this.userInteracted || currentText !== previousText) {
      // Editor normalisation (not a person) or a stale base: never write; resync instead.
      this.model.reconcileText(currentText);
      this.syncModelToDocument();
      return;
    }

    const change = computeTextChange(previousText, nextText);
    this.ytext.doc.transact(() => {
      if (change.to > change.from) {
        this.ytext.delete(change.from, change.to - change.from);
      }
      if (change.insert) {
        this.ytext.insert(change.from, change.insert);
      }
    }, BRIDGE_ORIGIN);
  }

  handleYTextChange(_event, transaction) {
    if (transaction.origin === BRIDGE_ORIGIN || !this.model) {
      return;
    }
    try {
      this.model.reconcileText(this.ytext.toString());
      this.renderModel();
    } catch (error) {
      this.onError(error);
    }
  }

  /** Replaces only the changed range of the document so selections map through. */
  replaceDocument(nodes) {
    const { state } = this.view;
    const nextDoc = this.schema.topNodeType.createAndFill(null, nodes)
      ?? this.schema.topNodeType.createAndFill();
    const start = state.doc.content.findDiffStart(nextDoc.content);
    if (start == null) {
      return;
    }
    let { a: endA, b: endB } = state.doc.content.findDiffEnd(nextDoc.content);
    const overlap = start - Math.min(endA, endB);
    if (overlap > 0) {
      endA += overlap;
      endB += overlap;
    }
    const transaction = state.tr
      .replace(start, endA, nextDoc.slice(start, endB))
      .setMeta('addToHistory', false);
    this.applyingRemote = true;
    try {
      this.view.dispatch(transaction);
    } finally {
      this.applyingRemote = false;
    }
  }

  /** Shows the model's nodes, demoting blocks the editor would silently rewrite to raw blocks. */
  renderModel() {
    this.replaceDocument(this.model.nodes);
    const docNodes = childrenOf(this.view.state.doc);
    const unstable = this.model.nodes.filter((value, index) => (
      docNodes[index] !== undefined
      && docNodes[index] !== value
      && value.type.name !== RAW_BLOCK_NODE
      && this.model.canonicalOf(docNodes[index]) !== this.model.canonicalOf(value)
    ));
    if (unstable.length > 0) {
      // e.g. a table with ragged rows that the table plugin would "fix" on load.
      const rawType = this.schema.nodes[RAW_BLOCK_NODE];
      for (const value of unstable) {
        this.model.replaceNode(value, rawType.create({ kind: 'unparsed', source: this.model.sourceOf(value) }));
      }
      this.replaceDocument(this.model.nodes);
    }
    this.syncModelToDocument();
  }

  /** Re-keys the model to the document's actual node objects without writing anything. */
  syncModelToDocument() {
    const expected = this.model.text;
    const text = this.model.applyNodes(childrenOf(this.view.state.doc));
    if (text !== expected) {
      this.model.reconcileText(expected);
    }
  }

  async destroy() {
    this.destroyed = true;
    this.ytext?.unobserve(this.handleYTextChange);
    for (const type of USER_INPUT_EVENTS) {
      this.container?.removeEventListener(type, this.handleUserInput, true);
    }
    this.container?.removeEventListener('click', this.handleContainerClick);
    if (this.crepe && this.view) {
      await this.crepe.destroy();
    }
    this.view = null;
    this.model = null;
  }
}
