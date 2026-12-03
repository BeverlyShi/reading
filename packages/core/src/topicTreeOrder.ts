/**
 * topicTreeOrder — 主题左栏文件树的手排顺序（磁盘文件本身没有顺序，另存一份）。
 *
 * 存在主题文件夹下的隐藏文件 `<主题>/.tree-order.json`：列树、监听都跳过隐藏项，跟着主题文件夹改名 / 删除走，
 * 也跟着 wiki 的 git 历史走。不放 `<主题>/.data/`（那是模块能读写的共享数据目录）。
 *
 * 格式：每个文件夹一份子项名字（磁盘上的文件名 / 文件夹名）的有序列表，键是相对主题文件夹的路径，`''` = 主题根。
 *   { "version": 1, "folders": { "": ["学习指南.md", "01 基础", "10 进阶"], "01 基础": ["a.md", "b.pdf"] } }
 * 记录外的项（用户在访达里新加的）由界面按名字排在记录的后面；记录里有、盘上已经没有的，读的时候忽略。
 */

export const TREE_ORDER_FILE = '.tree-order.json';

export interface TreeOrderDoc {
  version: 1;
  /** 相对主题文件夹的文件夹路径（'' = 主题根）→ 子项名字的有序列表 */
  folders: Record<string, string[]>;
}

/** 一个主题的顺序文件的 rel；主题名不合规（空、带斜杠、隐藏）返回 null */
export function treeOrderRel(topicDir: string): string | null {
  return topicDir && !topicDir.includes('/') && !topicDir.startsWith('.') ? `${topicDir}/${TREE_ORDER_FILE}` : null;
}

/** 这个 rel 是不是某个主题的顺序文件 */
export function isTreeOrderRel(rel: string): boolean {
  const segs = rel.split('/');
  return segs.length === 2 && segs[1] === TREE_ORDER_FILE && !!segs[0] && !segs[0].startsWith('.');
}

/** 读进来的文本 → 文档；坏了（不是 JSON、形状不对）当空记录，不拦文件树 */
export function parseTreeOrderDoc(text: string | null): TreeOrderDoc {
  const empty: TreeOrderDoc = { version: 1, folders: {} };
  if (!text) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
  const folders = (parsed as { folders?: unknown }).folders;
  if (!folders || typeof folders !== 'object' || Array.isArray(folders)) return empty;
  const out: Record<string, string[]> = {};
  for (const [dir, names] of Object.entries(folders)) {
    if (!Array.isArray(names)) continue;
    const clean = [...new Set(names.filter((name): name is string => typeof name === 'string' && name !== ''))];
    if (clean.length > 0) out[dir] = clean;
  }
  return { version: 1, folders: out };
}

export function serializeTreeOrderDoc(doc: TreeOrderDoc): string {
  const folders = Object.fromEntries(Object.entries(doc.folders).filter(([, names]) => names.length > 0).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return `${JSON.stringify({ version: 1, folders }, null, 2)}\n`;
}
