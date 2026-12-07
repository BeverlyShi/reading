/**
 * loadInitialDoc — 打开页面时把正文装进编辑器：整篇 DOM 只建一遍，大页面首屏先画、其余分帧补上。
 *
 * 一、只建一遍。TipTap 的 React 绑定：useEditor 当场在一个游离的 div 里把整篇文档画一遍；EditorContent
 * 挂上后再 setProps 换上 React NodeView，NodeView 函数换了身份，ProseMirror 只能把整篇 DOM 拆了重建。
 * 这里改成编辑器先挂一篇空文档（PLACEHOLDER_DOC），NodeView 就位后再用 view.updateState 装进正文——
 * 和 TipTap 自己建初始状态是同一回事（同一组插件各自按这篇正文 init），不派发事务：不进撤销历史、
 * 不触发 onUpdate（不会被当成用户改动去保存）、appendTransaction 不跑。
 *
 * 二、分帧。200 节的页面有一千多个顶层块、七千多个元素，一次插进页面，建 DOM 加首次样式计算与排版
 * 一帧要 100ms 以上。正文大时先装前面一段（够填满首屏），之后每画完一帧往末尾续一段，直到装完。
 * 续装走 state.applyInner（插件照常 apply，状态与文档始终一致；不跑 appendTransaction、不发 TipTap 事件），
 * 每段都接在末尾，前面已经画出来的位置一个不变。
 *
 * 没装完之前，凡是要读或改整篇的地方都先 completeInitialLoad 一口气装完：
 * 用户的第一下改动（onUpdate）、别处要往这页里写东西（openEditorsFor）、定位到某一段、光标放到末尾。
 * 存盘只会发生在用户改动之后，所以永远存不到半篇。
 */

import { createDocument, resolveFocusPosition, type Editor, type JSONContent } from '@tiptap/react';
import { EditorState, type Selection, type Transaction } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';

/** 挂载时的占位文档：只有一个空段落，建它的 DOM 几乎不花时间 */
export const PLACEHOLDER_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] };

/** 首段装多少（按节点数计，约等于建多少 DOM 元素）：够填满首屏、多一屏余量 */
const FIRST_BUDGET = 1200;
/** 之后每帧续装多少：建 DOM 加样式、排版控制在一帧 20ms 上下（4 核云端机器实测） */
const CHUNK_BUDGET = 2500;

interface Pending {
  /** 还没装进去的顶层块 */
  rest: PMNode[];
  cancel: () => void;
}

const loaded = new WeakSet<Editor>();
const pending = new WeakMap<Editor, Pending>();

type StateConfig = { fields: Array<{ name: string; init: (config: object, state: EditorState) => unknown }> };
type InternalState = EditorState & { applyInner?: (tr: Transaction) => EditorState };

/**
 * 换一篇文档、沿用原状态的配置（同一组插件）：各插件按新文档重新 init，和 EditorState.create 一样。
 * 不用 EditorState.create 是因为它总是新建配置，ProseMirror 见插件组换了身份，会把所有插件视图拆了重建、
 * 再把编辑器滚动位置清零——后者要先排版，整篇刚插进页面，这一下就是一次整页强制排版。
 * （config 与构造函数是 prosemirror-state 的内部成员，取不到时退回 EditorState.create）
 */
function stateWithDoc(prev: EditorState, doc: PMNode, selection?: Selection): EditorState {
  const config = (prev as unknown as { config?: StateConfig }).config;
  if (!config?.fields) return EditorState.create({ doc, plugins: prev.plugins, selection });
  const Ctor = EditorState as unknown as new (config: StateConfig) => EditorState;
  const next = new Ctor(config);
  const init = { doc, selection, schema: prev.schema, plugins: prev.plugins };
  for (const field of config.fields) (next as unknown as Record<string, unknown>)[field.name] = field.init(init, next);
  return next;
}

/** 块的分量：它自己加它里面的节点数（建多少 DOM 的近似） */
function weight(node: PMNode): number {
  let n = 1;
  node.descendants(() => { n += 1; });
  return n;
}

/** 从 blocks 开头取够 budget 分量的一段（至少一块） */
function take(blocks: readonly PMNode[], budget: number): number {
  let used = 0;
  let i = 0;
  while (i < blocks.length && (i === 0 || used < budget)) {
    used += weight(blocks[i]);
    i += 1;
  }
  return i;
}

/**
 * 换掉 view 的状态。React NodeView 在 isEditorContentInitialized 时每建一个就 flushSync 一次；
 * 首装还在 React 的提交阶段里（layout effect），先按「未就绪」走：一批 NodeView 攒到微任务里一起渲染，
 * 与 EditorContent 首次挂 NodeView 时同一条路。
 */
function replaceState(editor: Editor, state: EditorState): void {
  // （这个字段是 @tiptap/react 在运行时挂上的，类型里没有）
  const host = editor as Editor & { isEditorContentInitialized?: boolean };
  const ready = host.isEditorContentInitialized;
  host.isEditorContentInitialized = false;
  try {
    editor.view.updateState(state);
  } finally {
    host.isEditorContentInitialized = ready;
  }
}

/** 往末尾续装若干块：插件照常 apply，不跑 appendTransaction、不进历史、不算改动 */
function appendBlocks(editor: Editor, blocks: readonly PMNode[]): void {
  if (!blocks.length) return;
  const { state } = editor.view;
  const tr = state.tr.insert(state.doc.content.size, blocks as PMNode[])
    .setMeta('addToHistory', false)
    .setMeta('preventUpdate', true);
  const inner = (state as InternalState).applyInner;
  replaceState(editor, inner ? inner.call(state, tr) : state.apply(tr));
}

/** 装完了：订阅编辑器事务的浮层（气泡菜单、表格工具条）按整篇刷新一次 */
function settle(editor: Editor): void {
  if (editor.isDestroyed) return;
  const { view } = editor;
  view.dispatch(view.state.tr.setMeta('addToHistory', false).setMeta('preventUpdate', true));
}

/** 下一帧画完之后再跑 fn（rAF 在绘制前，里面再排的任务就落在绘制之后） */
function afterNextPaint(fn: () => void): () => void {
  let timer = 0;
  const frame = window.requestAnimationFrame(() => { timer = window.setTimeout(fn, 0); });
  return () => { window.cancelAnimationFrame(frame); window.clearTimeout(timer); };
}

function scheduleRest(editor: Editor, rest: PMNode[]): void {
  const entry: Pending = { rest, cancel: () => {} };
  pending.set(editor, entry);
  const step = () => {
    if (editor.isDestroyed) { pending.delete(editor); return; }
    const n = take(entry.rest, CHUNK_BUDGET);
    const batch = entry.rest.slice(0, n);
    entry.rest = entry.rest.slice(n);
    if (!entry.rest.length) pending.delete(editor);
    appendBlocks(editor, batch);
    if (entry.rest.length) entry.cancel = afterNextPaint(step);
    else settle(editor);
  };
  entry.cancel = afterNextPaint(step);
}

/** 还有没装完的块就现在一口气装完（见文件头：读写整篇之前必须先调） */
export function completeInitialLoad(editor: Editor): void {
  const entry = pending.get(editor);
  if (!entry) return;
  pending.delete(editor);
  entry.cancel();
  if (editor.isDestroyed) return;
  appendBlocks(editor, entry.rest);
  settle(editor);
}

/** 初始正文装进去了没有（装了首段就算；还在后台解析时编辑器里只有占位段落，改动一律不认） */
export function isInitialDocLoaded(editor: Editor): boolean {
  return loaded.has(editor);
}

/** 这只编辑器的正文是不是还在分帧装（测试与排查用） */
export function isLoadingInitialDoc(editor: Editor): boolean {
  return pending.has(editor);
}

export function loadInitialDoc(editor: Editor, content: JSONContent): void {
  // 每只编辑器只装一次：开发态 StrictMode 会把 effect 跑两遍，第二遍不能把用户已经开始的改动冲掉
  if (editor.isDestroyed || loaded.has(editor)) return;
  loaded.add(editor);
  const { schema, view } = editor;
  let doc: PMNode;
  try {
    doc = createDocument(content, schema, editor.options.parseOptions, { errorOnInvalidContent: false });
  } catch (error) {
    console.error('[wiki-editor] initial document could not be loaded', error);
    return;
  }
  const blocks: PMNode[] = [];
  doc.forEach(block => { blocks.push(block); });
  const first = take(blocks, FIRST_BUDGET);
  let head = doc;
  if (first < blocks.length) {
    let size = 0;
    for (let i = 0; i < first; i += 1) size += blocks[i].nodeSize;
    head = doc.copy(doc.content.cut(0, size));
  }
  replaceState(editor, stateWithDoc(view.state, head, resolveFocusPosition(head, editor.options.autofocus) ?? undefined));
  if (first < blocks.length) scheduleRest(editor, blocks.slice(first));
  else settle(editor);
}
