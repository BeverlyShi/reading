/**
 * wikiLayout — wiki 目录布局的口径（主题即文件夹 · 批 1）
 *
 * 两种布局并存（迁移前的 wiki、迁移失败回退时老布局还得能用）：
 *   · 老布局：页面类型由根下的固定目录决定（questions / excerpts / concepts / entities / 输出），
 *     主题是 `questions/<题>.md`；
 *   · 新布局（主题即文件夹）：根下一级文件夹里有 `主题.md`（磁盘上是 `主题.tiptap.json`）就是一个主题，
 *     主题页的标题是文件夹名；主题文件夹里的页面属于这个主题（由路径推出）。未归类的放 `待整理/`。
 *
 * 这里只放按 rel 就能回答的纯函数与常量，wikiIndex、改名、引用、标签页都从这里取，别各自拼路径。
 */

/** 主题本身的逻辑页文件名（磁盘上由 core 映射成 `主题.tiptap.json`） */
// i18n-exception: wiki 里的文件名（落盘数据）
export const TOPIC_FILE = '主题.md';

/** 老的「概念与实体」文件夹名：已不再是固定文件夹，只有老布局迁移与一次性清理（retireKnowledgeFolders）还认它 */
// i18n-exception: wiki 里的文件夹名（落盘数据）
export const KNOWLEDGE_SUBDIR = '概念与实体';

/** 未归类的页面与原文落在 wiki 根下的这个文件夹 */
// i18n-exception: wiki 里的文件夹名（落盘数据）
export const INBOX_DIR = '待整理';

/** 新布局摘录页的文件名后缀：`<原文名> 摘录.md` */
// i18n-exception: wiki 里的文件名（落盘数据）
export const EXCERPT_FILE_SUFFIX = ' 摘录';

/**
 * 替身文件：本主题引用了存放在别的主题里的一份资料。盘上是一个 `.md`，页头 `type: source-ref` + `book_id`，
 * 不是 wiki 页面，文件名 `<名字> 引用.md`。只记书 id、不写路径，原文件挪动时不用改写它。
 */
export const SOURCE_REF_TYPE = 'source-ref';
// i18n-exception: wiki 里的文件名（落盘数据）
export const SOURCE_REF_FILE_SUFFIX = ' 引用';

/** 原文文件的扩展名（算「原文名」时去掉）：二进制原件与网页 / 转写稿快照 */
const SOURCE_FILE_EXT = /\.(pdf|epub|mobi|md)$/i;

/**
 * 一份原文旁边的摘录页 rel：同目录 `<原文名> 摘录.md`。原文是文件夹（照片集）时同样挨着它放。
 * `AI/论文/MemGPT.pdf` → `AI/论文/MemGPT 摘录.md`。
 */
export function excerptRelForSource(sourceRel: string): string {
  const at = sourceRel.lastIndexOf('/');
  const dir = at === -1 ? '' : sourceRel.slice(0, at + 1);
  const name = sourceRel.slice(at + 1).replace(SOURCE_FILE_EXT, '');
  return `${dir}${name}${EXCERPT_FILE_SUFFIX}.md`;
}

/** 老布局的主题目录 */
export const LEGACY_TOPICS_DIR = 'questions';

/** 老布局按目录定类型的那几个根目录（含退役的 sources/）；它们永远不会是主题文件夹 */
// i18n-exception: wiki 里的文件夹名（落盘数据）
export const LEGACY_DIRS = ['questions', 'sources', 'excerpts', 'concepts', 'entities', '输出'];

function firstSeg(rel: string): string {
  const at = rel.indexOf('/');
  return at === -1 ? rel : rel.slice(0, at);
}

/** 根下这个名字能不能是主题文件夹：老目录、待整理、隐藏目录都不能 */
function canBeTopicDir(dir: string): boolean {
  return dir !== '' && !dir.startsWith('.') && !LEGACY_DIRS.includes(dir) && dir !== INBOX_DIR;
}

/** 新布局下这个主题的 rel：`<题>/主题.md` */
export function topicRelOf(title: string): string {
  return `${title}/${TOPIC_FILE}`;
}

/** 老布局下这个主题的 rel：`questions/<题>.md` */
export function legacyTopicRelOf(title: string): string {
  return `${LEGACY_TOPICS_DIR}/${title}.md`;
}

/** 新布局的主题文件：根下一级文件夹里的 `主题.md` */
export function isFolderTopicRel(rel: string): boolean {
  const segs = rel.split('/');
  return segs.length === 2 && segs[1] === TOPIC_FILE && canBeTopicDir(segs[0]);
}

/** 这个 rel 是不是主题页：老布局 `questions/` 下的，或新布局文件夹里的 `主题.md` */
export function isTopicRel(rel: string): boolean {
  return rel.startsWith(`${LEGACY_TOPICS_DIR}/`) || isFolderTopicRel(rel);
}

/**
 * 页所属的主题目录（新布局）：rel 的第一段，前提是它能当主题文件夹（老目录、待整理、根目录文件都是 null）。
 * 不给 topicDirs 时只看形状——对索引里的页面已经足够准（新布局下只有主题文件夹与待整理里的页进索引）；
 * 给了就只认这个集合里的目录（建索引时用，集合来自列树）。
 */
export function topicDirOf(rel: string, topicDirs?: ReadonlySet<string>): string | null {
  if (!rel.includes('/')) return null;
  const dir = firstSeg(rel);
  if (!canBeTopicDir(dir)) return null;
  if (topicDirs && !topicDirs.has(dir)) return null;
  return dir;
}

/** 页面是不是在 `待整理/` 里 */
export function isInboxRel(rel: string): boolean {
  return rel.startsWith(`${INBOX_DIR}/`);
}

/** 文件名去掉 .md（与标题无关的那一层：拼路径、改文件名时用） */
export function fileBaseOfRel(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

/**
 * 页面标题：文件名去掉 .md；新布局的主题页例外，标题是文件夹名（`X/主题.md` 的标题是 `X`）。
 * 全仓按 rel 推标题都走这一个。
 */
export function pageTitleOfRel(rel: string): string {
  if (isFolderTopicRel(rel)) return firstSeg(rel);
  return fileBaseOfRel(rel);
}

/** 列树结果里的主题文件夹：根下一级、直接含 `主题.md`（core 把 `主题.tiptap.json` 报成它）的目录 */
export function topicDirsOfTree(entries: Iterable<{ relPath: string; isDir: boolean }>): Set<string> {
  const dirs = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDir && isFolderTopicRel(entry.relPath)) dirs.add(firstSeg(entry.relPath));
  }
  return dirs;
}

/**
 * rel 在一次挪动（文件或文件夹，按前缀）之后的新 rel；不受影响返回 null。
 * 挪文件夹 `X` → `Y`：`X` 自己与 `X/…` 都换前缀，`XY/…` 不算。
 */
export function movedRel(rel: string, from: string, to: string): string | null {
  if (rel === from) return to;
  if (rel.startsWith(`${from}/`)) return `${to}${rel.slice(from.length)}`;
  return null;
}

/** 一批挪动套到一个 rel 上：命中第一条就用它；都没命中返回 null */
export function applyRelMoves(rel: string, moves: ReadonlyArray<{ from: string; to: string }>): string | null {
  for (const { from, to } of moves) {
    const next = movedRel(rel, from, to);
    if (next !== null) return next;
  }
  return null;
}
