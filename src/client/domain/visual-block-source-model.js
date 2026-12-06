import DiffMatchPatch from 'diff-match-patch';

import { segmentMarkdown } from './markdown-block-segmenter.js';

const BLANK_LINE_SEPARATOR = '\n\n';

/**
 * Serializers escape punctuation and encode edge spaces inconsistently (remark escapes `[[`
 * in some contexts but not others). Comparing and diffing in this form keeps that noise out
 * of the file; it is never written.
 */
export function normalizeCanonicalMarkdown(text) {
  return String(text)
    .replace(/\\([!-/:-@[-`{-~])/gu, '$1')
    .replace(/&#x20;/gu, ' ');
}

/** Longest common subsequence of two string arrays, as [leftIndex, rightIndex] pairs. */
function alignByText(left, right) {
  const rows = left.length + 1;
  const columns = right.length + 1;
  const lengths = new Uint32Array(rows * columns);
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      lengths[i * columns + j] = left[i] === right[j]
        ? lengths[(i + 1) * columns + j + 1] + 1
        : Math.max(lengths[(i + 1) * columns + j], lengths[i * columns + j + 1]);
    }
  }
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * Keeps the Markdown source of every top-level editor block, so the visual editor can turn
 * a changed document back into text while preserving the exact bytes of untouched blocks.
 *
 * Nodes are opaque: the model only relies on object identity plus the injected
 * `parseBlock(text) -> node[]`, `serializeNode(node) -> text`,
 * `createRawNode({ kind, source }) -> node` and `nodeText(node) -> text` adapters.
 */
export class VisualBlockSourceModel {
  constructor({ createRawNode, nodeText = (value) => value.textContent, parseBlock, serializeNode }) {
    this.createRawNode = createRawNode;
    this.nodeText = nodeText;
    this.parseBlock = parseBlock;
    this.serializeNode = serializeNode;
    this.differ = new DiffMatchPatch();
    this.differ.Diff_Timeout = 0.2;
    this.info = new Map();
    this.nodes = [];
    this.lead = '';
    this.trail = '';
    this.currentText = '';
  }

  get text() {
    return this.currentText;
  }

  load(text = '') {
    this.info = new Map();
    return this.reconcileText(text);
  }

  /** Remote/whole-text update: returns nodes, reusing current ones whose source is unchanged. */
  reconcileText(text = '') {
    const segments = segmentMarkdown(text);
    const pool = new Map();
    for (const current of this.nodes) {
      const entry = this.info.get(current);
      if (!entry) {
        continue;
      }
      const queue = pool.get(entry.text) ?? [];
      queue.push(current);
      pool.set(entry.text, queue);
    }

    const info = new Map();
    const nodes = [];
    let previous = null;
    for (const block of segments.blocks) {
      let value = pool.get(block.text)?.shift();
      const reusedEntry = value ? this.info.get(value) : null;
      if (!value) {
        value = this.createBlockNode(block);
      }
      info.set(value, {
        canonical: reusedEntry?.canonical ?? null,
        prev: previous,
        sepBefore: block.sepBefore,
        text: block.text,
      });
      nodes.push(value);
      previous = value;
    }

    this.info = info;
    this.nodes = nodes;
    this.lead = segments.lead;
    this.trail = segments.trail;
    this.currentText = text;
    return nodes;
  }

  createBlockNode(block) {
    if (!block.raw) {
      const parsed = this.parseBlock(block.text);
      if (parsed.length === 1) {
        return parsed[0];
      }
    }
    return this.createRawNode({ kind: block.raw ? block.kind : 'unparsed', source: block.text });
  }

  /** Normalized serialization, used only for comparing and diffing blocks. */
  canonicalOf(value) {
    const entry = this.info.get(value);
    if (entry) {
      entry.canonical ??= normalizeCanonicalMarkdown(this.serializeNode(value));
      return entry.canonical;
    }
    return normalizeCanonicalMarkdown(this.serializeNode(value));
  }

  /** Local edit: returns the new Markdown text for the editor's current top-level nodes. */
  applyNodes(nextNodes) {
    const previousNodes = this.nodes;
    let prefix = 0;
    while (prefix < previousNodes.length && prefix < nextNodes.length && previousNodes[prefix] === nextNodes[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < previousNodes.length - prefix
      && suffix < nextNodes.length - prefix
      && previousNodes[previousNodes.length - 1 - suffix] === nextNodes[nextNodes.length - 1 - suffix]
    ) {
      suffix += 1;
    }

    const nextSet = new Set(nextNodes);
    const oldMiddle = previousNodes.slice(prefix, previousNodes.length - suffix)
      .filter((value) => !nextSet.has(value));
    const newMiddle = nextNodes.slice(prefix, nextNodes.length - suffix)
      .filter((value) => !this.info.has(value));

    // origin: new node -> old node it replaces; resolved: new node -> its Markdown text.
    const origin = new Map();
    const resolved = new Map();
    const newSerialized = newMiddle.map((value) => this.serializeNode(value));
    const newCanonical = newSerialized.map(normalizeCanonicalMarkdown);
    const oldCanonical = oldMiddle.map((value) => this.canonicalOf(value));
    const matches = alignByText(oldCanonical, newCanonical);

    const pairGap = (oldStart, oldEnd, newStart, newEnd) => {
      for (let offset = 0; newStart + offset < newEnd; offset += 1) {
        const newIndex = newStart + offset;
        const oldIndex = oldStart + offset;
        const value = newMiddle[newIndex];
        if (oldIndex < oldEnd) {
          origin.set(value, oldMiddle[oldIndex]);
          resolved.set(value, this.patchThrough({
            newCanonical: newCanonical[newIndex],
            newNode: value,
            newSerialized: newSerialized[newIndex],
            oldCanonical: oldCanonical[oldIndex],
            oldNode: oldMiddle[oldIndex],
          }));
        } else {
          resolved.set(value, newSerialized[newIndex]);
        }
      }
    };

    let oldCursor = 0;
    let newCursor = 0;
    for (const [oldIndex, newIndex] of matches) {
      pairGap(oldCursor, oldIndex, newCursor, newIndex);
      origin.set(newMiddle[newIndex], oldMiddle[oldIndex]);
      resolved.set(newMiddle[newIndex], this.info.get(oldMiddle[oldIndex]).text);
      oldCursor = oldIndex + 1;
      newCursor = newIndex + 1;
    }
    pairGap(oldCursor, oldMiddle.length, newCursor, newMiddle.length);

    const info = new Map();
    let text = this.lead;
    let previousOutput = null;
    for (const value of nextNodes) {
      const known = this.info.get(value);
      const source = origin.has(value) ? this.info.get(origin.get(value)) : known;
      const blockText = known ? known.text : (resolved.get(value) ?? this.serializeNode(value));
      if (!known && blockText.trim() === '') {
        continue;
      }

      let sepBefore = '';
      if (previousOutput) {
        const previousOrigin = origin.get(previousOutput) ?? previousOutput;
        const keepSeparator = source
          && source.sepBefore.includes('\n')
          && (source.sepBefore.includes(BLANK_LINE_SEPARATOR) || source.prev === previousOrigin);
        sepBefore = keepSeparator ? source.sepBefore : BLANK_LINE_SEPARATOR;
      }

      text += sepBefore + blockText;
      info.set(value, {
        canonical: known ? known.canonical : null,
        prev: previousOutput,
        sepBefore,
        text: blockText,
      });
      previousOutput = value;
    }
    text += previousOutput ? this.trail : '';

    this.info = info;
    this.nodes = nextNodes;
    this.currentText = text;
    return text;
  }

  /** Swaps one top-level node for another that stands for the same source text. */
  replaceNode(previous, next) {
    const entry = this.info.get(previous);
    if (!entry) {
      return;
    }
    this.info.delete(previous);
    this.info.set(next, { ...entry, canonical: null });
    for (const other of this.info.values()) {
      if (other.prev === previous) {
        other.prev = next;
      }
    }
    this.nodes = this.nodes.map((value) => (value === previous ? next : value));
  }

  sourceOf(value) {
    return this.info.get(value)?.text ?? null;
  }

  /** Character offset of a top-level node's source in the current text, or -1. */
  offsetOf(target) {
    let offset = this.lead.length;
    for (const value of this.nodes) {
      const entry = this.info.get(value);
      if (!entry) {
        continue;
      }
      offset += entry.sepBefore.length;
      if (value === target) {
        return offset;
      }
      offset += entry.text.length;
    }
    return -1;
  }

  /**
   * Applies the user's change (canonical old → new) onto the block's original source, so its
   * markers, escapes and spacing survive. Verified by re-parsing; else the serialized block.
   */
  patchThrough({ newCanonical, newNode, newSerialized, oldCanonical, oldNode }) {
    const original = this.info.get(oldNode)?.text ?? newSerialized;
    if (oldCanonical === newCanonical) {
      return original;
    }
    const mapped = this.mapEdit(oldCanonical, newCanonical, original);
    const reparsed = this.parseBlock(mapped);
    if (
      reparsed.length === 1
      && normalizeCanonicalMarkdown(this.serializeNode(reparsed[0])) === newCanonical
      && this.nodeText(reparsed[0]) === this.nodeText(newNode)
    ) {
      return mapped;
    }
    return newSerialized;
  }

  /** Replays the character edits between two canonical texts at the matching places in `original`. */
  mapEdit(oldCanonical, newCanonical, original) {
    const edits = this.differ.diff_main(oldCanonical, newCanonical);
    const alignment = this.differ.diff_main(oldCanonical, original);
    const operations = [];
    let position = 0;
    for (const [operation, text] of edits) {
      if (operation === DiffMatchPatch.DIFF_EQUAL) {
        position += text.length;
      } else if (operation === DiffMatchPatch.DIFF_DELETE) {
        operations.push({ from: position, insert: '', to: position + text.length });
        position += text.length;
      } else {
        operations.push({ from: position, insert: text, to: position });
      }
    }

    let result = original;
    for (const { from, insert, to } of operations.reverse()) {
      const mappedFrom = this.differ.diff_xIndex(alignment, from);
      const mappedTo = to === from ? mappedFrom : this.differ.diff_xIndex(alignment, to);
      result = result.slice(0, mappedFrom) + insert + result.slice(Math.max(mappedFrom, mappedTo));
    }
    return result;
  }
}
