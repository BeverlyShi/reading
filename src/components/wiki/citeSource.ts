/**
 * citeSource — 引用 / 复制带出处时，把出处指到的块 id 送进源页面（段落引用 · 场景 2e）
 *
 * 选中的那一段可能从来没打过块 id：复制或「引用」那一刻在编辑器里现打一个（见 WikiEditor 的
 * stampSelectionBlocks），可编辑的编辑器由自己的自动保存落盘；只读编辑器没有自动保存，得另找路。
 * 这里最要命的不是打 id，是**别把用户正在编辑的内容冲掉**：同一页可能正开在另一栏里编辑，
 * 直接写盘的话，那只编辑器随后的一次自动保存会把它自己那份不带 id 的正文写回去，
 * 刚打的 id 静默消失，出处立刻变成「来源已删除」。
 *
 * 所以 persistBlockIdsFromReadOnly 分两条路：
 * ① 这一页还开着别的编辑器（在下面这张注册表里）→ 把同一个 id 打进那几只，由它们的自动保存落盘；
 * ② 没开着 → 现读一次磁盘、补上 ` ^id`、写回去（顺手 markUserEdit，免得自己的写入被
 *    审查引擎当成外部 agent 改的）。
 * 开着但那一段在编辑器里找不到（用户刚改过那句话）就干脆不写——宁可出处变灰，也不赌一次覆盖。
 * 注册表另有两个用处：「引用到…」往开着的总结里追加（citeTo），引用块底部那行判断 id 是否还在。
 */

import type { Editor } from '@tiptap/react';
import { listCitableBlocks, nativeBlockText, withBlockIdAt, type CitableBlock } from '@/services/wiki/blockIds';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { completeInitialLoad } from './loadInitialDoc';

/** 当前挂在屏幕上的编辑器：rel → 编辑器实例（主栏与预览栏可能同时开着同一页） */
const openEditors = new Map<string, Set<Editor>>();

/** 挂载时登记，返回注销函数（WikiEditor 在 effect 里用） */
export function registerWikiEditor(rel: string, editor: Editor): () => void {
  const set = openEditors.get(rel) ?? new Set<Editor>();
  set.add(editor);
  openEditors.set(rel, set);
  return () => {
    const current = openEditors.get(rel);
    if (!current) return;
    current.delete(editor);
    if (current.size === 0) openEditors.delete(rel);
  };
}

/** 这一页现在开着的编辑器（导出供测试钉住口径） */
export function openEditorsFor(rel: string): Editor[] {
  const editors = [...(openEditors.get(rel) ?? [])];
  // 要往这页里读写了：大页面还在分帧装正文的，先装完（见 loadInitialDoc）
  for (const editor of editors) completeInitialLoad(editor);
  return editors;
}

/** 能打块 id 的块：与 WikiEditor 的 isBlockIdType 同口径 */
function isBlockIdType(name: string): boolean {
  return name === 'paragraph' || name === 'heading';
}

/** 比对时抹掉全部空白：markdown 里的软换行到了编辑器里可能是空格也可能是换行节点 */
function squash(text: string): string {
  return text.replace(/\s+/g, '');
}

/**
 * 在开着的编辑器里找到这一段并打上 id。已经有 id 就用它那个（编辑器里的比磁盘新）；
 * 找不到那一段返回 null——内容对不上就什么都不做。
 */
function stampInEditor(editor: Editor, block: CitableBlock, blockId: string): string | null {
  const target = squash(block.text);
  let pos = -1;
  editor.state.doc.forEach((node, offset) => {
    if (pos !== -1) return;
    if (isBlockIdType(node.type.name) && (squash(node.textContent) === target || squash(nativeBlockText(node.toJSON())) === target)) pos = offset;
  });
  if (pos === -1) return null;
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return null;
  // 编辑器里已经有 id 了（刚复制过、还没落盘）：用它那个，不再打第二个
  const existing = node.attrs.blockId;
  if (typeof existing === 'string' && existing) return existing;
  if (!editor.isEditable) return null;
  // 属性改动不动块的大小，别处的光标与选区都还在原处
  editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId }));
  return blockId;
}

/** 只读编辑器复制时现打的一个块 id：它还只在那只编辑器的文档里，得设法进磁盘 */
export interface ReadOnlyStamp {
  blockId: string;
  /** 这一段在编辑器里的纯文字（`[[链接]]` 这类原子节点不计） */
  text: string;
  /** 这一段序列化回 markdown 的样子：磁盘上写着的是它，优先按它匹配 */
  raw: string;
}

/** 两种文字择一对上就算找到：源页面是 markdown 时磁盘上带着 `**` `[[]]`，编辑器里没有 */
function stampEither(editor: Editor, stamp: ReadOnlyStamp): string | null {
  const block: CitableBlock = { index: 0, text: stamp.text, blockId: null };
  return stampInEditor(editor, block, stamp.blockId)
    ?? stampInEditor(editor, { ...block, text: stamp.raw }, stamp.blockId);
}

/**
 * 只读编辑器里现打的块 id 落盘（跨页复制 · 只读来源页）。
 *
 * 只读编辑器没有自动保存，`handleRefCopy` 打进它文档里的 id 不会自己进磁盘，
 * 出处就指不到段落。两条路与 `ensureSourceBlockId` 同一套口径：
 * ① 这一页还开着可编辑的栏（主栏在编、右侧只读栏在复制）→ 把**同一个** id 打进那几只编辑器，
 *    由它们的自动保存落盘，两边不会互相盖；任一只里找不到那一段就整批不写；
 * ② 没开着 → 现读一次磁盘，按去空白的文字匹配到块下标，逐段补 ` ^id`，一次写回。
 *
 * 返回是否写成。写不成不回滚剪贴板——粘出来的角标会是灰的，用户可以「去掉出处」，
 * 总好过为了标一处出处去覆盖别人的正文。
 */
export async function persistBlockIdsFromReadOnly(
  root: string,
  rel: string,
  stamps: ReadOnlyStamp[],
): Promise<boolean> {
  if (stamps.length === 0) return true;

  const editors = openEditorsFor(rel);
  if (editors.length > 0) {
    // 同一页开了好几栏就每一栏都打上：只有一栏认得的话，别栏的自动保存照样会把 id 冲掉
    return stamps.every(stamp => editors.map(editor => stampEither(editor, stamp)).every(id => id !== null));
  }

  const text = await readFile(root, rel);
  const blocks = listCitableBlocks(text);
  const taken = new Set<number>();
  let next = text;
  for (const stamp of stamps) {
    const hit = blocks.find(block => !block.blockId && !taken.has(block.index)
      && (squash(block.text) === squash(stamp.raw) || squash(block.text) === squash(stamp.text)));
    if (!hit) return false;
    const after = withBlockIdAt(next, hit.index, stamp.blockId);
    if (after === next) return false;
    taken.add(hit.index);
    next = after;
  }
  await writeFile(root, rel, next, { commit: false });
  // 指纹推到刚写下去的这一版，否则自己的写入会被对账当成外部 agent 改的（见 pageAttribution）
  await markUserEdit(root, rel, next).catch(() => {});
  return true;
}

