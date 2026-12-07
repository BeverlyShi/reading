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

// ── 顺序的改写（从界面 src/services/topics/topicTreeOrder.ts 搬来，任务 14：服务里挪 / 改名 / 删除时同一份） ──

/** 内存里的顺序：键是完整的文件夹 rel（主题根就是主题名），值是子项名字的有序列表 */
export type TreeOrder = ReadonlyMap<string, readonly string[]>;

export interface TreeOrderMove {
  from: string;
  to: string;
}

function parentOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

const within = (rel: string, dir: string) => rel === dir || rel.startsWith(`${dir}/`);
const dedupe = (names: readonly string[]) => [...new Set(names.filter(Boolean))];

// ── 纯函数 ──────────────────────────────────────────────────────────────────

/** 盘上的文档（键相对主题）→ 内存里的 TreeOrder（键是完整 rel） */
export function docToTreeOrder(topic: string, doc: TreeOrderDoc): TreeOrder {
  return new Map(Object.entries(doc.folders).map(([dir, names]) => [dir ? `${topic}/${dir}` : topic, names]));
}

/** TreeOrder 里这个主题的部分 → 盘上的文档 */
export function treeOrderToDoc(topic: string, order: TreeOrder): TreeOrderDoc {
  const folders: Record<string, string[]> = {};
  for (const [dir, names] of order) {
    if (!within(dir, topic) || names.length === 0) continue;
    folders[dir === topic ? '' : dir.slice(topic.length + 1)] = [...names];
  }
  return { version: 1, folders };
}

/** 整层换成这份顺序 */
export function setOrderLevel(order: TreeOrder, dir: string, names: readonly string[]): TreeOrder {
  const next = dedupe(names);
  const current = order.get(dir);
  if (current && current.length === next.length && current.every((name, i) => name === next[i])) return order;
  const out = new Map(order);
  out.set(dir, next);
  return out;
}

/**
 * 挪动 / 改名之后：挪走的文件夹连同里面各层的记录换到新位置；同一层里改名原地换名字、位置不动；
 * 挪到别的文件夹的从旧那层摘掉（新那层的位置由拖放时先记好；没记的按名字排在记录后面）。没变化原样返回。
 */
export function rekeyOrder(order: TreeOrder, moves: readonly TreeOrderMove[]): TreeOrder {
  let out: Map<string, readonly string[]> | null = null;
  const edit = () => (out ??= new Map(order));
  for (const { from, to } of moves) {
    if (!from || !to || from === to) continue;
    const current = () => out ?? order;
    for (const [key, names] of [...current()]) {
      if (!within(key, from)) continue;
      edit().delete(key);
      edit().set(`${to}${key.slice(from.length)}`, names);
    }
    const fromDir = parentOf(from);
    const fromName = baseName(from);
    const level = current().get(fromDir);
    if (!level?.includes(fromName)) continue;
    if (fromDir === parentOf(to)) {
      const toName = baseName(to);
      edit().set(fromDir, dedupe(level.map(name => (name === fromName ? toName : name))));
    } else {
      edit().set(fromDir, level.filter(name => name !== fromName));
    }
  }
  return out ?? order;
}

/** 删掉之后：从所在那层摘掉名字，删掉的文件夹连同里面各层的记录一起丢 */
export function removeFromOrder(order: TreeOrder, rels: readonly string[]): TreeOrder {
  let out: Map<string, readonly string[]> | null = null;
  const edit = () => (out ??= new Map(order));
  for (const rel of rels) {
    if (!rel) continue;
    for (const key of [...(out ?? order).keys()]) if (within(key, rel)) edit().delete(key);
    const dir = parentOf(rel);
    const level = (out ?? order).get(dir);
    if (level?.includes(baseName(rel))) edit().set(dir, level.filter(name => name !== baseName(rel)));
  }
  return out ?? order;
}
