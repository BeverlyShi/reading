/**
 * reviewLive — 常驻编辑器里的边看批注边编辑（AI 改动批注改版 · 第二步）
 *
 * 批注展开时不再把正文切块只读渲染：正文就是平时那个编辑器，这个插件在它上面实时画改动标记。
 * 每次文档变化重算一遍：有效快照 = mergeSnapshot(base, 正文, 快照)，待审条目 = diffNodes(有效快照, 正文)
 * （规则见 services/wiki/liveReview）。条目与有效快照放在插件状态里，批注卡（ReviewMargin）从这里读。
 *
 * 撤销一条就是一次普通编辑（把那一处换回快照里的样子），走自动保存、能 Cmd+Z；
 * 保留一条只动快照，由调用方落库（onAccept），正文不变。
 */

import { Extension, type Editor, type JSONContent } from '@tiptap/react';
import { Fragment, Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { diffNodes, mergeSnapshot, type LiveChange, type ReviewNodes } from '@/services/wiki/liveReview';
import { nodeMarks, removedWidget } from './reviewMarks';

export interface LiveReviewConfig {
  /** 磁盘上已知的那一版（顶层节点，口径同编辑器） */
  base: ReviewNodes;
  /** 审查快照 */
  snapshot: ReviewNodes;
}

export interface LiveReviewState {
  config: LiveReviewConfig | null;
  active: string | null;
  changes: LiveChange[];
  /** 有效快照（并进了用户修改的快照） */
  merged: ReviewNodes;
  /** 正文当前的顶层节点 */
  current: ReviewNodes;
  deco: DecorationSet;
}

type Meta = { config?: LiveReviewConfig | null; active?: string | null };

export const liveReviewKey = new PluginKey<LiveReviewState>('reviewLive');

const jsonCache = new WeakMap<PMNode, JSONContent>();

/** 正文顶层节点的 JSON（按节点对象缓存：没改过的节点下次还是同一个对象，比较键也跟着复用） */
function currentNodes(doc: PMNode): ReviewNodes {
  const nodes: ReviewNodes = [];
  doc.forEach(child => {
    let json = jsonCache.get(child);
    if (!json) {
      json = child.toJSON() as JSONContent;
      jsonCache.set(child, json);
    }
    nodes.push(json);
  });
  return nodes;
}

/** 第 index 个顶层节点的起点；index 等于节点数时是文末 */
function childPos(doc: PMNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index && i < doc.childCount; i++) pos += doc.child(i).nodeSize;
  return pos;
}

function compute(doc: PMNode, schema: Schema, config: LiveReviewConfig | null, active: string | null): LiveReviewState {
  if (!config) return { config, active, changes: [], merged: [], current: [], deco: DecorationSet.empty };
  const current = currentNodes(doc);
  const merged = mergeSnapshot(config.base, current, config.snapshot);
  const changes = diffNodes(merged, current);
  const decorations: Decoration[] = [];
  for (const change of changes) {
    const extra = active === change.id ? ' review-active' : '';
    const pos = childPos(doc, change.curIndex);
    if (change.kind === 'removed') {
      decorations.push(removedWidget(pos, change.oldNode!, schema, change.id, extra));
      continue;
    }
    const node = doc.child(change.curIndex);
    decorations.push(Decoration.node(pos, pos + node.nodeSize, {
      'data-review-id': change.id,
      ...(change.kind === 'added' ? { class: `review-ins-block${extra}` } : {}),
    }));
    decorations.push(...nodeMarks(node, pos, schema, change.kind === 'rewritten' ? change.oldNode! : null, change.id, extra));
  }
  return { config, active, changes, merged, current, deco: DecorationSet.create(doc, decorations) };
}

export const ReviewLive = Extension.create({
  name: 'reviewLive',
  addProseMirrorPlugins() {
    return [new Plugin<LiveReviewState>({
      key: liveReviewKey,
      state: {
        init: (_, state) => compute(state.doc, state.schema, null, null),
        apply: (tr, prev, _old, state) => {
          const meta = tr.getMeta(liveReviewKey) as Meta | undefined;
          if (!meta && !tr.docChanged) return prev;
          const config = meta && 'config' in meta ? meta.config ?? null : prev.config;
          const active = meta && 'active' in meta ? meta.active ?? null : prev.active;
          return compute(state.doc, state.schema, config, active);
        },
      },
      props: {
        decorations: state => liveReviewKey.getState(state)?.deco,
      },
    })];
  },
});

export function liveReviewState(state: EditorState): LiveReviewState | undefined {
  return liveReviewKey.getState(state);
}

/** 换一份比对基准（打开 / 保存 / 保留一条之后）；null = 不在批注态 */
export function setLiveReviewConfig(editor: Editor, config: LiveReviewConfig | null) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(liveReviewKey, { config } satisfies Meta).setMeta('addToHistory', false));
}

export function setLiveReviewActive(editor: Editor, active: string | null) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr.setMeta(liveReviewKey, { active } satisfies Meta).setMeta('addToHistory', false));
}

/** ✗ 撤销一条：那一处换回快照里的样子（普通编辑，自动保存、可 Cmd+Z） */
export function revertLiveChange(editor: Editor, change: LiveChange) {
  const { state } = editor;
  const pos = childPos(state.doc, change.curIndex);
  const tr = state.tr;
  if (change.kind === 'added') {
    tr.delete(pos, pos + state.doc.child(change.curIndex).nodeSize);
  } else {
    const old = PMNode.fromJSON(state.schema, change.oldNode!);
    if (change.kind === 'rewritten') tr.replaceWith(pos, pos + state.doc.child(change.curIndex).nodeSize, old);
    else tr.insert(pos, old);
  }
  editor.view.dispatch(tr);
}

/** 全部撤销：正文换成有效快照（用户自己写的保留，AI 的改动全部退回） */
export function revertAllLive(editor: Editor, merged: ReviewNodes) {
  const { state } = editor;
  const nodes = merged.length ? merged : [{ type: 'paragraph' }];
  const fragment = Fragment.fromArray(nodes.map(node => PMNode.fromJSON(state.schema, node)));
  editor.view.dispatch(state.tr.replaceWith(0, state.doc.content.size, fragment));
}
