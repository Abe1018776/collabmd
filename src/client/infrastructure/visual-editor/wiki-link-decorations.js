import { Plugin, PluginKey } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';

// [[target]], [[target|alias]] and [[target#heading|alias]]; embeds (![[...]]) are raw blocks.
const WIKI_LINK_PATTERN = /(?<!!)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/gu;

function buildDecorations(doc) {
  const decorations = [];
  doc.descendants((node, pos) => {
    if (!node.isText || node.marks.some((mark) => mark.type.spec.code)) {
      return;
    }
    for (const match of node.text.matchAll(WIKI_LINK_PATTERN)) {
      const start = pos + match.index;
      const end = start + match[0].length;
      const target = match[1].trim();
      const labelStart = match[2] === undefined ? start + 2 : start + 2 + match[1].length + 1;
      const labelEnd = end - 2;
      decorations.push(
        Decoration.inline(start, labelStart, { class: 'visual-wiki-link-syntax' }),
        Decoration.inline(labelStart, labelEnd, {
          class: 'visual-wiki-link',
          'data-wiki-target': target,
          title: `${target} (Ctrl+click to open)`,
        }),
        Decoration.inline(labelEnd, end, { class: 'visual-wiki-link-syntax' }),
      );
    }
  });
  return DecorationSet.create(doc, decorations);
}

function isCoarsePointer() {
  return Boolean(globalThis.matchMedia?.('(pointer: coarse)').matches);
}

/**
 * Shows [[wiki links]] as links while keeping their Markdown text untouched.
 * Ctrl/Cmd+click (or a tap on touch screens) opens the target.
 */
export function createWikiLinkPlugin({ onOpenWikiLink }) {
  return new Plugin({
    key: new PluginKey('collabmd-visual-wiki-links'),
    props: {
      decorations: (state) => buildDecorations(state.doc),
      handleClick: (_view, _pos, event) => {
        const link = event.target?.closest?.('.visual-wiki-link[data-wiki-target]');
        if (!link || !(event.ctrlKey || event.metaKey || isCoarsePointer())) {
          return false;
        }
        event.preventDefault();
        onOpenWikiLink(link.getAttribute('data-wiki-target'));
        return true;
      },
    },
  });
}
