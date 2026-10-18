/**
 * reviewMarks — 正文里的改动标记（AI 改动批注改版）
 *
 * 两处用：只读的逐块渲染（ReviewMarks，整块一个 ReviewMark）与常驻编辑器里的边看批注边编辑
 * （reviewLive 按节点调这里的 nodeMarks / removedWidget）。画法一样：
 *   · 新加的 —— 文字标淡蓝底 + 下划线（.review-ins）；
 *   · 删掉的 —— 文字划掉（.review-del）；
 *   · 改写的 —— 拿旧节点与新节点逐词比（reviewInlineDiff），新加的字标蓝，删掉的字以划线小片段插回原位。
 * 只是装饰，不改文档。
 */

import { Extension, type JSONContent } from '@tiptap/react';
import { DOMSerializer, Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { atomToken, diffInline, plainTextOfJson, tokenize } from '@/services/wiki/reviewInlineDiff';

export type ReviewMark =
  | { mode: 'insert' }
  | { mode: 'delete' }
  | { mode: 'rewrite'; old: JSONContent };

interface Token { text: string; from: number; to: number }

/** 一个文本块切成带位置的词（pos 是这个文本块节点自己的位置），末尾补一个宽度 0 的换行词 */
function textblockTokens(node: PMNode, pos: number, out: Token[]) {
  node.forEach((child, offset) => {
    const start = pos + 1 + offset;
    if (child.isText) {
      let at = start;
      for (const text of tokenize(child.text ?? '')) {
        out.push({ text, from: at, to: at + text.length });
        at += text.length;
      }
    } else {
      out.push({ text: atomToken(child.attrs), from: start, to: start + child.nodeSize });
    }
  });
  const end = pos + node.nodeSize - 1;
  out.push({ text: '\n', from: end, to: end });
}

/** 节点（在 pos 处；整篇 doc 传 -1）里所有文字切成带位置的词 */
function tokensOf(node: PMNode, pos: number): Token[] {
  const tokens: Token[] = [];
  if (node.isTextblock) {
    textblockTokens(node, pos, tokens);
    return tokens;
  }
  node.descendants((child, rel) => {
    if (!child.isTextblock) return true;
    textblockTokens(child, pos + 1 + rel, tokens);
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

function deletedWidget(pos: number, text: string, key: string, className: string): Decoration {
  return Decoration.widget(pos, () => {
    const span = document.createElement('span');
    span.className = className;
    span.textContent = text;
    span.setAttribute('contenteditable', 'false');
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

/**
 * 一个节点（在 pos 处；整篇 doc 传 -1）的标记。old 给了就是改写（逐词比），没给就是整块新加。
 * extra 加在每段装饰的 class 上（批注卡被点中时那一处加深）。
 */
export function nodeMarks(node: PMNode, pos: number, schema: Schema, old: JSONContent | null, keyPrefix: string, extra = ''): Decoration[] {
  const ins = `review-ins${extra}`;
  const del = `review-del${extra}`;
  const tokens = tokensOf(node, pos);
  if (!old) return inlineRanges(tokens, ins);

  let oldTokens: Token[] | null = null;
  try {
    oldTokens = tokensOf(PMNode.fromJSON(schema, old), -1);
  } catch {
    oldTokens = null;
  }
  const start = tokens[0]?.from ?? pos + 1;
  if (!oldTokens) {
    const text = plainTextOfJson(old).replace(/\s+/g, ' ').trim();
    return [...(text ? [deletedWidget(start, text, `${keyPrefix}-all${extra}`, del)] : []), ...inlineRanges(tokens, ins)];
  }

  const a = oldTokens.map(token => token.text);
  const b = tokens.map(token => token.text);
  const decorations: Decoration[] = [];
  let bi = 0;
  diffInline(a, b).forEach((op, index) => {
    if (op.kind === 'equal') { bi = op.b[1]; return; }
    if (op.kind === 'insert') {
      decorations.push(...inlineRanges(tokens.slice(op.b[0], op.b[1]), ins));
      bi = op.b[1];
      return;
    }
    const text = readable(a.slice(op.a[0], op.a[1]));
    if (!text.trim()) return;
    const at = tokens[bi]?.from ?? tokens[tokens.length - 1]?.to ?? start;
    decorations.push(deletedWidget(at, text, `${keyPrefix}-${index}-${text.length}${extra}`, del));
  });
  return decorations;
}

/** 被删掉的整个节点：按快照里的样子画在原位并整块划掉（不可编辑），data-review-id 供批注卡定位 */
export function removedWidget(pos: number, old: JSONContent, schema: Schema, id: string, extra = ''): Decoration {
  return Decoration.widget(pos, () => {
    const wrap = document.createElement('div');
    wrap.className = `review-del-block${extra}`;
    wrap.setAttribute('contenteditable', 'false');
    wrap.dataset.reviewId = id;
    try {
      wrap.appendChild(DOMSerializer.fromSchema(schema).serializeNode(PMNode.fromJSON(schema, old)));
    } catch {
      const p = document.createElement('p');
      p.textContent = plainTextOfJson(old);
      wrap.appendChild(p);
    }
    return wrap;
  }, { side: -1, key: `removed-${id}${extra}`, ignoreSelection: true, stopEvent: () => true });
}

// ── 只读逐块渲染用：整块一个 ReviewMark ────────────────────────────────────

function build(doc: PMNode, schema: Schema, mark: ReviewMark): DecorationSet {
  const tokens = tokensOf(doc, -1);
  if (mark.mode === 'insert') return DecorationSet.create(doc, inlineRanges(tokens, 'review-ins'));
  if (mark.mode === 'delete') return DecorationSet.create(doc, inlineRanges(tokens, 'review-del'));
  // 改写：整篇当一个节点比，旧版本身也是一篇 doc
  return DecorationSet.create(doc, nodeMarks(doc, -1, schema, mark.old, 'del'));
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
