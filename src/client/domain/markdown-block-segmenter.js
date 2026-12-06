import markdownIt from 'markdown-it';

import { extractYamlFrontmatter } from '../../domain/yaml-frontmatter.js';

// Fence languages that render as diagrams or data views, never as plain code.
const RAW_FENCE_LANGUAGES = new Set(['base', 'math', 'mermaid', 'plantuml', 'puml']);
const EMBED_PATTERN = /!\[\[[^\]\n]+\]\]/u;
const MATH_BLOCK_PATTERN = /^\s*\$\$/u;
const DETAILS_OPEN_PATTERN = /^\s*<details[\s>]/iu;
const DETAILS_CLOSE_PATTERN = /<\/details>\s*$/iu;

const EDITABLE_TOKEN_KINDS = new Map([
  ['blockquote_open', 'blockquote'],
  ['bullet_list_open', 'bullet_list'],
  ['fence', 'fence'],
  ['heading_open', 'heading'],
  ['hr', 'hr'],
  ['ordered_list_open', 'ordered_list'],
  ['paragraph_open', 'paragraph'],
  ['table_open', 'table'],
]);

let sharedParser = null;

function getParser() {
  sharedParser ??= markdownIt({ html: true });
  return sharedParser;
}

function isBlankLine(line) {
  return line.trim() === '';
}

function classifyToken(token, blockText) {
  if (token.type === 'html_block') {
    return { kind: 'html', raw: true };
  }
  if (token.type === 'code_block') {
    return { kind: 'code', raw: true };
  }
  if (token.type === 'fence') {
    const language = String(token.info || '').trim().split(/\s+/u)[0].toLowerCase();
    if (RAW_FENCE_LANGUAGES.has(language)) {
      return { kind: 'diagram', raw: true };
    }
  }

  const kind = EDITABLE_TOKEN_KINDS.get(token.type);
  if (!kind) {
    return { kind: 'unparsed', raw: true };
  }
  if (kind === 'paragraph' && MATH_BLOCK_PATTERN.test(blockText)) {
    return { kind: 'math', raw: true };
  }
  if (kind === 'paragraph' && EMBED_PATTERN.test(blockText)) {
    return { kind: 'embed', raw: true };
  }
  return { kind, raw: false };
}

function collectRanges(text, lines) {
  const ranges = [];
  let parseSource = text;

  const frontmatter = extractYamlFrontmatter(text);
  if (frontmatter) {
    ranges.push({ classification: { kind: 'frontmatter', raw: true }, end: frontmatter.endLine, start: 0 });
    parseSource = frontmatter.bodyMarkdown;
  }

  for (const token of getParser().parse(parseSource, {})) {
    if (token.level !== 0 || token.nesting === -1 || !token.map) {
      continue;
    }
    const [start, rawEnd] = token.map;
    let end = rawEnd;
    while (end > start + 1 && isBlankLine(lines[end - 1])) {
      end -= 1;
    }
    if (token.type === 'html_block' && DETAILS_OPEN_PATTERN.test(lines[start])) {
      // A <details> section spans blank lines; keep it whole so it stays one raw block.
      const closeLine = lines.findIndex((line, index) => index >= start && DETAILS_CLOSE_PATTERN.test(line));
      end = Math.max(end, closeLine + 1);
    }
    const blockText = lines.slice(start, end).join('\n');
    ranges.push({ classification: classifyToken(token, blockText), end, start });
  }

  // Non-blank lines no token claimed (reference definitions, footnotes...) stay raw.
  const covered = new Array(lines.length).fill(false);
  for (const range of ranges) {
    covered.fill(true, range.start, range.end);
  }
  for (let line = 0; line < lines.length; line += 1) {
    if (covered[line] || isBlankLine(lines[line])) {
      continue;
    }
    const start = line;
    while (line + 1 < lines.length && !covered[line + 1] && !isBlankLine(lines[line + 1])) {
      line += 1;
    }
    ranges.push({ classification: { kind: 'unparsed', raw: true }, end: line + 1, start });
  }

  return ranges.sort((left, right) => left.start - right.start);
}

/**
 * Splits Markdown into top-level blocks with exact source text, so
 * `lead + blocks[0].text + blocks[1].sepBefore + blocks[1].text + ... + trail`
 * reproduces the input byte-for-byte. `raw` blocks must never be re-serialized.
 */
export function segmentMarkdown(text = '') {
  const source = String(text ?? '');
  const lines = source.split('\n');
  const lineStarts = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  const blocks = [];
  let cursor = 0;
  let lead = '';
  for (const range of collectRanges(source, lines)) {
    const from = lineStarts[range.start];
    const to = lineStarts[range.end - 1] + lines[range.end - 1].length;
    if (from < cursor) {
      // Overlaps the previous block (e.g. inside a <details> section): absorb it as raw.
      if (to > cursor) {
        const previous = blocks[blocks.length - 1];
        previous.text += source.slice(cursor, to);
        previous.endLine = range.end;
        previous.raw = true;
        cursor = to;
      }
      continue;
    }
    const gap = source.slice(cursor, from);
    if (blocks.length === 0) {
      lead = gap;
    }
    blocks.push({
      endLine: range.end,
      kind: range.classification.kind,
      raw: range.classification.raw,
      sepBefore: blocks.length === 0 ? '' : gap,
      startLine: range.start + 1,
      text: source.slice(from, to),
    });
    cursor = to;
  }

  if (blocks.length === 0) {
    return { blocks, lead: source, trail: '' };
  }
  return { blocks, lead, trail: source.slice(cursor) };
}

export function joinMarkdownSegments({ blocks = [], lead = '', trail = '' } = {}) {
  let text = lead;
  for (const block of blocks) {
    text += block.sepBefore + block.text;
  }
  return text + trail;
}
