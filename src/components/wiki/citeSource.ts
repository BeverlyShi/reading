/**
 * citeSource — 「引用段落」落地前的那一步：把出处指到的块 id 拿到手（段落引用 · 场景 2e）
 *
 * 用户挑中的那一段可能从来没打过块 id，得现打一个并让它进到源页面的磁盘文件里，
 * 否则出处指不到具体段落。这里最要命的不是打 id，是**别把用户正在编辑的内容冲掉**：
 * 源页面此刻可能正开在右侧预览栏里编辑（PeekColumn 里也是一只 WikiEditor），
 * 直接写盘的话，那只编辑器随后的一次自动保存会把它自己那份不带 id 的正文写回去，
 * 刚打的 id 静默消失，正文里的出处立刻变成「来源已删除」。
 *
 * 所以分两条路：
 * ① 源页面开着（在下面这张注册表里）→ 走那只编辑器的 transaction 打 id，
 *    id 从此在它的文档里，由它自己的自动保存落盘，两边不会互相盖；
 * ② 没开着 → 现读一次磁盘、补上 ` ^id`、写回去（顺手 markUserEdit，免得自己的写入被
 *    审查引擎当成外部 agent 改的）。
 * 开着但那一段在编辑器里找不到（用户刚改过那句话）就干脆不写，让上层提示重试——
 * 宁可这一次引不成，也不赌一次覆盖。
 *
 * 只读页面上直接复制（persistBlockIdsFromReadOnly）走的是同两条路：只读编辑器没有自动保存，
 * 复制那一刻打进它文档里的 id 同样得有人送进磁盘。
 */

import type { Editor, JSONContent } from '@tiptap/react';
import { listCitableBlocks, nativeBlockText, newBlockId, withBlockIdAt, type CitableBlock } from '@/services/wiki/blockIds';
import { excerptBlock, type RefPayload } from '@/services/wiki/refClipboard';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { readFile, writeFile } from '@/services/wiki/wikiService';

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
  return [...(openEditors.get(rel) ?? [])];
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

export type BlockIdResult =
  | { ok: true; blockId: string; /** 这次真往磁盘写了（上层据此排一次索引增量） */ wrote: boolean }
  /** 源页面正开着编辑且内容对不上：这次不写，让用户重试 */
  | { ok: false };

/** 拿到这一段的块 id：已经有就直接用，没有就现打一个并想办法让它进磁盘 */
export async function ensureSourceBlockId(
  root: string,
  rel: string,
  block: CitableBlock,
): Promise<BlockIdResult> {
  if (block.blockId) return { ok: true, blockId: block.blockId, wrote: false };
  const blockId = newBlockId();

  const editors = openEditorsFor(rel);
  if (editors.length > 0) {
    // 同一页开了好几栏就每一栏都打上：只有一栏认得的话，别栏的自动保存照样会把 id 冲掉
    const stamped = editors.map(editor => stampInEditor(editor, block, blockId));
    const hit = stamped.find(id => id !== null) ?? null;
    if (!hit || stamped.some(id => id === null)) return { ok: false };
    return { ok: true, blockId: hit, wrote: false };
  }

  // 现读一次而不是用搜索器手上那份：从列出段落到点确认之间，文件可能已经被外部改过
  const text = await readFile(root, rel);
  const next = withBlockIdAt(text, block.index, blockId);
  if (next === text) return { ok: false };
  await writeFile(root, rel, next, { commit: false });
  // 指纹推到刚写下去的这一版，否则自己的写入会被对账当成外部 agent 改的（见 pageAttribution）
  await markUserEdit(root, rel, next).catch(() => {});
  return { ok: true, blockId, wrote: true };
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

/** 搜索器挑中的那一段：两个入口拿它各落各的形态 */
export interface CiteTarget {
  rel: string;
  /** 页面标题（= 文件名）：出处角标 `[[标题#^块id]]` 里用的就是它 */
  title: string;
  blockId: string;
  text: string;
}

function payloadOf(target: CiteTarget): RefPayload {
  return {
    v: 1,
    rel: target.rel,
    title: target.title,
    blocks: [{ blockId: target.blockId, text: target.text }],
  };
}

/** 引用块（形态一）：摘录内容就是挑中那一段，出处只在围栏属性里 */
export function excerptFromTarget(target: CiteTarget): JSONContent {
  const paragraphs = target.text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(text => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
  const nodes = paragraphs.length > 0 ? paragraphs : [{ type: 'paragraph' }];
  return excerptBlock(nodes, payloadOf(target));
}
