/**
 * reviewMarks — 批注展开时正文里的改动标记（AI 改动批注改版）
 *
 * 审查态的正文逐块只读渲染，改过的块交给 WikiEditor 时带一个 ReviewMark，这里把它画成装饰：
 *   · insert —— 整块是新加的，所有文字标淡蓝底 + 下划线（.review-ins）；
 *   · delete —— 整块被删了（画的是快照里的旧内容），所有文字划掉（.review-del）；
 *   · rewrite —— 拿旧块与当前块逐词比（reviewInlineDiff），新加的字标蓝，删掉的字以划线小片段插回原位。
 * 只是装饰，不改文档：保留 / 撤销照旧走 usePageReview。
 */

import { Extension, type JSONContent } from '@tiptap/react';
import { Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { atomToken, diffInline, plainTextOfJson, tokenize } from '@/services/wiki/reviewInlineDiff';

export type ReviewMark =
  | { mode: 'insert' }
  | { mode: 'delete' }
  | { mode: 'rewrite'; old: JSONContent };

interface Token { text: string; from: number; to: number }

/** 文档切成带位置的词：文字按 tokenize 切，行内原子节点一个词，每个文本块末尾补一个换行词（位置为块尾，宽度 0） */
function tokensOf(doc: PMNode): Token[] {
  const tokens: Token[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        let at = start;
        for (const text of tokenize(child.text ?? '')) {
          tokens.push({ text, from: at, to: at + text.length });
          at += text.length;
        }
      } else {
        tokens.push({ text: atomToken(child.attrs), from: start, to: start + child.nodeSize });
      }
    });
    const end = pos + node.nodeSize - 1;
    tokens.push({ text: '\n', from: end, to: end });
    return false;
  });
  return tokens;
}

/** 连续的词并成一段装饰（中间没断开的才并） */
function inlineRanges(tokens: Token[], className: string): Decoration[] {
  const decorations: Decoration[] = [];
  let from = -1;
  let to = -1;
  const flush = () => {
    if (from >= 0 && to > from) decorations.push(Decoration.inline(from, to, { class: className }));
    from = -1;
    to = -1;
  };
  for (const token of tokens) {
    if (token.to === token.from) continue;
    if (from >= 0 && token.from === to) { to = token.to; continue; }
    flush();
    from = token.from;
    to = token.to;
  }
  flush();
  return decorations;
}

function deletedWidget(pos: number, text: string, key: string): Decoration {
  return Decoration.widget(pos, () => {
    const span = document.createElement('span');
    span.className = 'review-del';
    span.textContent = text;
    return span;
  }, { side: -1, key, ignoreSelection: true });
}

/** 删掉的词拼回可读文字：原子节点去掉打头的私用区字符，段间换行改空格（两头的段尾换行不要） */
function readable(tokens: string[]): string {
  let from = 0;
  let to = tokens.length;
  while (from < to && tokens[from] === '\n') from++;
  while (to > from && tokens[to - 1] === '\n') to--;
  return tokens.slice(from, to).map(token => (token.startsWith('') ? token.slice(1) : token === '\n' ? ' ' : token)).join('');
}

function build(doc: PMNode, schema: Schema, mark: ReviewMark): DecorationSet {
  const tokens = tokensOf(doc);
  if (mark.mode === 'insert') return DecorationSet.create(doc, inlineRanges(tokens, 'review-ins'));
  if (mark.mode === 'delete') return DecorationSet.create(doc, inlineRanges(tokens, 'review-del'));

  let old: Token[] | null = null;
  try {
    old = tokensOf(PMNode.fromJSON(schema, mark.old));
  } catch {
    old = null;
  }
  const start = tokens[0]?.from ?? 1;
  if (!old) {
    // 旧块装不进当前的 schema（极少见）：整段算删旧换新
    const text = plainTextOfJson(mark.old).replace(/\s+/g, ' ').trim();
    return DecorationSet.create(doc, [
      ...(text ? [deletedWidget(start, text, 'del-all')] : []),
      ...inlineRanges(tokens, 'review-ins'),
    ]);
  }

  const a = old.map(token => token.text);
  const b = tokens.map(token => token.text);
  const decorations: Decoration[] = [];
  let bi = 0;
  diffInline(a, b).forEach((op, index) => {
    if (op.kind === 'equal') { bi = op.b[1]; return; }
    if (op.kind === 'insert') {
      decorations.push(...inlineRanges(tokens.slice(op.b[0], op.b[1]), 'review-ins'));
      bi = op.b[1];
      return;
    }
    const text = readable(a.slice(op.a[0], op.a[1]));
    if (!text.trim()) return;
    const at = tokens[bi]?.from ?? tokens[tokens.length - 1]?.to ?? start;
    decorations.push(deletedWidget(at, text, `del-${index}`));
  });
  return DecorationSet.create(doc, decorations);
}

const key = new PluginKey<DecorationSet>('reviewMarks');

export const ReviewMarks = Extension.create<{ mark: ReviewMark | null }>({
  name: 'reviewMarks',
  addOptions() {
    return { mark: null };
  },
  addProseMirrorPlugins() {
    const mark = this.options.mark;
    if (!mark) return [];
    return [new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state) => build(state.doc, state.schema, mark),
        apply: (tr, set) => set.map(tr.mapping, tr.doc),
      },
      props: {
        decorations: state => key.getState(state),
      },
    })];
  },
});
