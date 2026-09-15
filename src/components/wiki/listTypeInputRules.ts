/**
 * listTypeInputRules — 在列表项里敲 `- ` / `1. ` 就地换列表类型
 *
 * 官方 BulletList/OrderedList 的输入规则是 wrappingInputRule：把当前段落包进一个新列表。
 * 但列表项里的段落是 listItem 的第一个子块（schema `paragraph block*`），这个位置
 * findWrapping 找不出包裹路径，规则静默失效——用户看到的就是 `-` 原样打在行首。
 * 所以这里先接一手：认出「listItem 的第一段」这种场合，直接把所在列表换成目标类型。
 *
 * 只把当前这一项拆出来换（前后的兄弟项留在原列表），跟 Notion 一致；toggleList 会把
 * 整个列表连兄弟项一起转掉，不是用户在一行里敲标记时想要的。换完顺手与相邻的同类型
 * 列表合并，免得连着敲几行留下一串各含一项的列表。
 *
 * 本扩展只是编辑行为，不进 markdownRoundtrip 的 wikiMarkdownExtensions（那是 schema /
 * 往返共用表）。规则挂在官方规则之后，返回 null 时官方规则照旧兜底（比如列表项的第二段，
 * 那里 findWrapping 是成立的，该包成嵌套列表就包）。
 */

import { Extension, InputRule } from '@tiptap/react';
import { canJoin } from '@tiptap/pm/transform';
import type { Attrs, NodeType } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';

const LIST_TYPES = ['bulletList', 'orderedList'];

/**
 * 只有两边都是 `type` 才合。光靠 canJoin 不行：两种列表的内容都是 listItem，
 * ProseMirror 认为它们「可接续」，无序列表会被直接并回有序列表里，换类型等于没换。
 */
function joinSameType(tr: Transaction, pos: number, type: NodeType) {
  const $pos = tr.doc.resolve(pos);
  if ($pos.nodeBefore?.type !== type || $pos.nodeAfter?.type !== type) return;
  if (canJoin(tr.doc, pos)) tr.join(pos);
}

/**
 * 把光标所在列表项拆出来换成 `target` 类型。返回 null = 本规则不管这一手，
 * 让官方规则继续（也就不会吞掉用户敲的字符）。
 */
function retypeList(
  state: EditorState,
  range: { from: number; to: number },
  target: string,
  attrs?: Attrs,
): void | null {
  const $from = state.doc.resolve(range.from);
  // 段落必须正好是 listItem 的第一个子块；taskItem 不在此列（勾选框列表另有语义）
  const itemDepth = $from.depth - 1;
  if (itemDepth < 1) return null;
  if ($from.node(itemDepth).type.name !== 'listItem') return null;
  if ($from.index(itemDepth) !== 0) return null;

  const list = $from.node(itemDepth - 1);
  if (!LIST_TYPES.includes(list.type.name)) return null;
  if (list.type.name === target) return null;

  // 位置全在改动之前记下：后面的 split 会让 itemEnd 之后的坐标漂移
  const listPos = $from.before(itemDepth - 1);
  const itemStart = $from.before(itemDepth);
  const itemEnd = $from.after(itemDepth);
  const index = $from.index(itemDepth - 1);
  const count = list.childCount;

  // state 是 chainable state，state.tr 就是这一轮要派发的共享事务，直接改它
  const tr = state.tr;
  tr.delete(range.from, range.to);

  // 先切后面再切前面：前一刀不会动到 itemStart，反过来就要重新映射
  if (index < count - 1) tr.split(tr.mapping.map(itemEnd), 1);
  let start = listPos;
  if (index > 0) {
    tr.split(itemStart, 1);
    start = itemStart + 1;
  }

  const type = state.schema.nodes[target];
  tr.setNodeMarkup(start, type, attrs);

  // 与相邻的同类型列表合并，同样先后再前：反过来前一刀会把 end 顶偏
  const node = tr.doc.nodeAt(start);
  if (node) joinSameType(tr, start + node.nodeSize, type);
  joinSameType(tr, start, type);
}

export const listTypeInputRules = Extension.create({
  name: 'listTypeInputRules',

  addInputRules() {
    return [
      new InputRule({
        find: /^\s*([-+*])\s$/,
        handler: ({ state, range }) => retypeList(state, range, 'bulletList'),
      }),
      new InputRule({
        find: /^(\d+)\.\s$/,
        handler: ({ state, range, match }) => retypeList(state, range, 'orderedList', { start: Number(match[1]) }),
      }),
    ];
  },
});
