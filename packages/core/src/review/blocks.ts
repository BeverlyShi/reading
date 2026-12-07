/**
 * reviewBlocks — wiki 页面的段落级分块（问题导向知识库 · 批 4a）
 *
 * 审查要对「快照 ↔ 当前内容」做段落级 diff，前提是把 markdown 切成语义完整的块：
 *   · frontmatter（文件第一行就是 `---`，到闭合围栏为止）整块，单独一类；
 *   · ``` / ~~~ 围栏代码块整块（里面的空行不切）；
 *   · `:::` 容器指令整块，含嵌套一直吃到最外层闭合；
 *   · 其余按空行切段。
 * 块与块之间的空白（换行、连续空行）不属于任何块，挂在下一块的 `before` 上、文末的挂
 * `trailing`——这样 splitBlocks → joinBlocks 是逐字节还原，审查改一块不会顺手动别处的空行。
 */

import { parseNativeTopic, serializeNativeTopic, type NativeTopicDocument } from '../service/migrations/nativeTopic.js';

export type ReviewBlockKind = 'frontmatter' | 'code' | 'container' | 'paragraph' | 'tiptap';

export interface ReviewBlock {
  kind: ReviewBlockKind;
  /** 块正文，不含末尾换行（末尾换行归到下一块的 before / 文末 trailing） */
  text: string;
  /** 紧挨这块之前的空白：上一块的换行 + 中间的空行。第一块上挂的是文首空白 */
  before: string;
}

export interface ReviewBlockDoc {
  blocks: ReviewBlock[];
  /** 最后一块之后的空白；全文没有块时整篇空白都在这里 */
  trailing: string;
  native?: NativeTopicDocument;
}

const CODE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const CONTAINER_OPEN = /^ {0,3}:{3,}[ \t]*\S/;
const CONTAINER_CLOSE = /^ {0,3}:{3,}[ \t]*$/;
const FM_FENCE = /^(---|\.\.\.)[ \t]*$/;

/** 按换行切行，保留行尾终止符（\r\n 一并留在行里），拼回去要逐字节一致 */
function toLines(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function isBlank(line: string): boolean {
  return line.trim() === '';
}

/** 去掉行尾终止符——行里带着 \n，行尾锚点 `$` 才对得上 */
function lineBody(line: string): string {
  return line.replace(/\r?\n$/, '');
}

/** 围栏字符与长度：用来判断闭合围栏够不够长 */
function fenceOf(line: string): { char: string; len: number } | null {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  return m ? { char: m[1][0], len: m[1].length } : null;
}

/** 代码块扫到闭合围栏（同字符、不短于开围栏）之后一行；没闭合就吃到文末 */
function scanCode(lines: string[], start: number): number {
  const open = fenceOf(lines[start])!;
  for (let i = start + 1; i < lines.length; i++) {
    const close = fenceOf(lines[i]);
    if (close && close.char === open.char && close.len >= open.len && /^ {0,3}(`{3,}|~{3,})[ \t]*$/.test(lineBody(lines[i]))) {
      return i + 1;
    }
  }
  return lines.length;
}

/** 容器扫到最外层闭合；嵌套按 `:::name` 进、`:::` 出计数，里面的代码块整段跳过 */
function scanContainer(lines: string[], start: number): number {
  let depth = 1;
  let i = start + 1;
  while (i < lines.length) {
    if (CODE_OPEN.test(lines[i])) {
      i = scanCode(lines, i);
      continue;
    }
    if (CONTAINER_CLOSE.test(lineBody(lines[i]))) {
      depth--;
      i++;
      if (depth === 0) return i;
      continue;
    }
    if (CONTAINER_OPEN.test(lines[i])) depth++;
    i++;
  }
  return lines.length;
}

/** frontmatter 的闭合围栏行；没有就不算 frontmatter（与 frontmatter.ts 的口径一致） */
function findFrontmatterEnd(lines: string[]): number {
  for (let i = 1; i < lines.length; i++) {
    if (FM_FENCE.test(lines[i].trim())) return i + 1;
  }
  return -1;
}

/** 普通段落：吃到空行、文末，或下一个代码块 / 容器的开头为止 */
function scanParagraph(lines: string[], start: number): number {
  let i = start + 1;
  while (i < lines.length && !isBlank(lines[i]) && !CODE_OPEN.test(lines[i]) && !CONTAINER_OPEN.test(lines[i])) i++;
  return i;
}

/** 全文 → 块序列。Markdown 容错分块；原生主题按顶层 JSON 节点切分。 */
export function splitBlocks(text: string): ReviewBlockDoc {
  const native = parseNativeTopic(text);
  if (native) {
    return {
      native,
      blocks: [
        { kind: 'frontmatter', text: native.head, before: '' },
        ...(native.doc.content ?? []).map(node => ({ kind: 'tiptap' as const, text: JSON.stringify(node), before: '' })),
      ],
      trailing: '',
    };
  }
  const lines = toLines(text);
  const blocks: ReviewBlock[] = [];
  let pending = '';
  let i = 0;

  while (i < lines.length) {
    if (isBlank(lines[i])) {
      pending += lines[i];
      i++;
      continue;
    }

    const start = i;
    let kind: ReviewBlockKind;
    let end: number;
    const atFileStart = blocks.length === 0 && pending === '';
    const fmEnd = atFileStart && lines[start].trim() === '---' ? findFrontmatterEnd(lines) : -1;

    if (fmEnd !== -1) {
      kind = 'frontmatter';
      end = fmEnd;
    } else if (CODE_OPEN.test(lines[start])) {
      kind = 'code';
      end = scanCode(lines, start);
    } else if (CONTAINER_OPEN.test(lines[start])) {
      kind = 'container';
      end = scanContainer(lines, start);
    } else {
      kind = 'paragraph';
      end = scanParagraph(lines, start);
    }

    // 没闭合的围栏会一路吃到文末，尾部空行退回给块间空白
    while (end - 1 > start && isBlank(lines[end - 1])) end--;

    const raw = lines.slice(start, end).join('');
    const eol = /\r?\n$/.exec(raw);
    blocks.push({ kind, text: eol ? raw.slice(0, eol.index) : raw, before: pending });
    pending = eol ? eol[0] : '';
    i = end;
  }

  return { blocks, trailing: pending };
}

/** 块序列 → 全文。Markdown 逐字节还原，原生主题保留 JSON 节点与页头。 */
export function joinBlocks(doc: ReviewBlockDoc): string {
  if (doc.native) {
    return serializeNativeTopic({
      ...doc.native,
      head: doc.blocks.find(block => block.kind === 'frontmatter')?.text ?? '',
      doc: { ...doc.native.doc, content: doc.blocks.filter(block => block.kind === 'tiptap').map(block => JSON.parse(block.text)) },
    });
  }
  let out = '';
  for (const block of doc.blocks) out += block.before + block.text;
  return out + doc.trailing;
}

/** 两个块序列的正文是否完全一致（只看文本，不看块间空白） */
export function blockTextsEqual(a: ReviewBlock[], b: ReviewBlock[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((block, i) => block.text === b[i].text);
}

/**
 * 往块序列里插一块：块间空白按邻居推。插在开头时把文首空白让给新块，被顶下去的那块补一个空行。
 */
export function insertBlock(doc: ReviewBlockDoc, index: number, block: ReviewBlock): ReviewBlockDoc {
  const blocks = doc.blocks.map(b => ({ ...b }));
  if (blocks.length === 0) return { ...doc, blocks: [{ ...block, before: '' }] };
  if (index <= 0) {
    const before = blocks[0].before;
    blocks[0].before = '\n\n';
    blocks.unshift({ ...block, before });
    return { ...doc, blocks };
  }
  const before = index < blocks.length ? blocks[index].before : '\n\n';
  blocks.splice(index, 0, { ...block, before });
  return { ...doc, blocks };
}

/** 从块序列里删一块：删掉第一块时把文首空白传给接班的那块 */
export function removeBlock(doc: ReviewBlockDoc, index: number): ReviewBlockDoc {
  const blocks = doc.blocks.map(b => ({ ...b }));
  if (index < 0 || index >= blocks.length) return { ...doc, blocks };
  if (index === 0 && blocks.length > 1) blocks[1].before = blocks[0].before;
  blocks.splice(index, 1);
  return { ...doc, blocks };
}

/** 替换一块的正文与类型，块间空白留原样 */
export function replaceBlock(doc: ReviewBlockDoc, index: number, block: ReviewBlock): ReviewBlockDoc {
  const blocks = doc.blocks.map(b => ({ ...b }));
  if (index < 0 || index >= blocks.length) return { ...doc, blocks };
  blocks[index] = { ...block, before: blocks[index].before };
  return { ...doc, blocks };
}
