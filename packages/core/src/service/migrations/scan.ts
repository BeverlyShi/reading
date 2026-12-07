/**
 * 迁移用的全库扫描：列树 → 认出哪些文件是页面、是什么类型 → 读全文。只在内容版本落后时跑一次。
 *
 * 页面认定与界面索引同口径（src/services/wiki/wikiIndex.ts 的 slotOf / folderTypeOf，wikiLayout.ts 的主题文件夹规则）：
 *   · 老目录（questions / excerpts / concepts / entities / 输出）按目录定类型；`sources/` 下的旧内容总结不算（另有迁移）；
 *   · 新布局：`<主题>/主题.md` 是主题；主题文件夹与 `待整理/` 里的 .md 看页头：`type: source` / `source-ref` 不是页面，
 *     `type: excerpt` 或有 book_id 且文件名以「 摘录」结尾的是摘录，其余是总结（退役的 concept / entity 也算总结）。
 * 名字解析（resolveName）同 src/services/wiki/pageView.ts：先按完整 rel，再按标题；同名按类型优先级、同类型的优先。
 *
 * 这是任务 9（索引搬进服务）之前的权宜：任务 9 落地后改用服务里的正式索引。
 */
import { normalizeLinkRel, normalizeLinkTarget, pageMeta } from './pageText.js';

export type PageType = 'question' | 'excerpt' | 'output';
type DirType = PageType | 'source';

export const TOPIC_FILE = '主题.md'; // i18n-exception: wiki 里的固定文件名（落盘数据）
export const INBOX_DIR = '待整理'; // i18n-exception: wiki 里的固定文件夹名（落盘数据）
const OUTPUT_DIR = '输出'; // i18n-exception: wiki 里的固定文件夹名（落盘数据）
const LEGACY_DIRS = ['questions', 'sources', 'excerpts', 'concepts', 'entities', OUTPUT_DIR];
const EXCERPT_FILE_SUFFIX = ' 摘录'; // i18n-exception: 落盘文件名后缀
const SOURCE_REF_TYPE = 'source-ref';
const IGNORED_NAMES = ['CLAUDE.md'];

/** 目录 → 页面类型；顺序同时是跨目录重名时的裁决顺序 */
const DIR_TYPES: Array<[string, DirType]> = [
  ['questions', 'question'],
  ['sources', 'source'],
  ['excerpts', 'excerpt'],
  ['concepts', 'output'],
  ['entities', 'output'],
  [OUTPUT_DIR, 'output'],
];
const PAGE_TYPE_ORDER: DirType[] = DIR_TYPES.map(([, t]) => t);
const LEGACY_ROOT_DIRS = new Set(DIR_TYPES.map(([dir]) => dir));

const firstSeg = (rel: string) => {
  const at = rel.indexOf('/');
  return at === -1 ? rel : rel.slice(0, at);
};

function canBeTopicDir(dir: string): boolean {
  return dir !== '' && !dir.startsWith('.') && !LEGACY_DIRS.includes(dir) && dir !== INBOX_DIR;
}

export function isFolderTopicRel(rel: string): boolean {
  const segs = rel.split('/');
  return segs.length === 2 && segs[1] === TOPIC_FILE && canBeTopicDir(segs[0]);
}

export function topicDirOf(rel: string, topicDirs?: ReadonlySet<string>): string | null {
  if (!rel.includes('/')) return null;
  const dir = firstSeg(rel);
  if (!canBeTopicDir(dir)) return null;
  if (topicDirs && !topicDirs.has(dir)) return null;
  return dir;
}

export function pageTitleOfRel(rel: string): string {
  if (isFolderTopicRel(rel)) return firstSeg(rel);
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

function legacyTypeOf(rel: string): DirType | null {
  const segs = rel.split('/');
  const dir = segs[0];
  if (dir === OUTPUT_DIR) return segs.length === 2 ? 'output' : null;
  return DIR_TYPES.find(([d]) => d === dir)?.[1] ?? null;
}

type Slot = { kind: 'legacy'; type: DirType } | { kind: 'topic' } | { kind: 'folder' };

function slotOf(rel: string, topicDirs: ReadonlySet<string>): Slot | null {
  if (!rel.toLowerCase().endsWith('.md')) return null;
  const segs = rel.split('/');
  if (segs.length < 2 || IGNORED_NAMES.includes(segs[segs.length - 1])) return null;
  if (LEGACY_ROOT_DIRS.has(segs[0])) {
    const type = legacyTypeOf(rel);
    return type ? { kind: 'legacy', type } : null;
  }
  if (isFolderTopicRel(rel)) return { kind: 'topic' };
  if (segs[0] === INBOX_DIR) return { kind: 'folder' };
  return topicDirOf(rel, topicDirs) ? { kind: 'folder' } : null;
}

export function isRetiredPageType(type: string | null | undefined): boolean {
  const t = type?.trim().toLowerCase();
  return t === 'concept' || t === 'entity';
}

export interface ScannedPage {
  rel: string;
  type: PageType;
  title: string;
  /** 新布局文件夹里的页，页头还写着退役的 concept / entity */
  retiredType: boolean;
  /** 页头还留着老 relations 块 */
  legacyRelations: boolean;
}

export interface WikiScan {
  pages: Map<string, ScannedPage>;
  /** 读不出来的页（不进 pages，迁移跳过，下次再看） */
  readFailures: string[];
}

/** 列树里的一项（core/wiki 的 WikiEntry 同形） */
export interface TreeEntry {
  relPath: string;
  isDir: boolean;
}

/** 树里哪些文件可能是页面（读盘前就能按路径筛掉的筛掉） */
export function candidatePageRels(tree: readonly TreeEntry[]): { rels: string[]; topicDirs: Set<string> } {
  const topicDirs = new Set<string>();
  for (const e of tree) if (!e.isDir && isFolderTopicRel(e.relPath)) topicDirs.add(firstSeg(e.relPath));
  const rels: string[] = [];
  for (const e of tree) {
    if (e.isDir) continue;
    const slot = slotOf(e.relPath, topicDirs);
    if (!slot || (slot.kind === 'legacy' && slot.type === 'source')) continue;
    rels.push(e.relPath);
  }
  return { rels, topicDirs };
}

/** 一页的全文 → 页面（不是页面返回 null，如新布局的原文快照与替身） */
export function classifyPage(rel: string, text: string, topicDirs: ReadonlySet<string>): ScannedPage | null {
  const slot = slotOf(rel, topicDirs);
  if (!slot) return null;
  const meta = pageMeta(text);
  let type: PageType;
  let retiredType = false;
  if (slot.kind === 'legacy') {
    if (slot.type === 'source') return null;
    type = slot.type;
  } else if (slot.kind === 'topic') {
    type = 'question';
  } else {
    const t = meta.type?.trim().toLowerCase();
    if (t === 'source' || t === SOURCE_REF_TYPE) return null;
    const base = (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
    type = t === 'excerpt' || (meta.bookId && base.endsWith(EXCERPT_FILE_SUFFIX)) ? 'excerpt' : 'output';
    retiredType = isRetiredPageType(meta.type);
  }
  return { rel, type, title: pageTitleOfRel(rel), retiredType, legacyRelations: meta.legacyRelations };
}

// ── 名字解析 ──────────────────────────────────────────────────────────────

const REL_KEY_PREFIX = '\u0000rel:';
export type NameIndex = Map<string, ScannedPage[]>;

export function buildNameIndex(pages: Iterable<ScannedPage>): NameIndex {
  const names: NameIndex = new Map();
  for (const page of pages) {
    const relKey = normalizeLinkRel(page.rel);
    if (relKey) names.set(REL_KEY_PREFIX + relKey, [page]);
    const key = normalizeLinkTarget(page.title);
    const bucket = names.get(key);
    if (bucket) bucket.push(page);
    else names.set(key, [page]);
  }
  for (const bucket of names.values()) {
    bucket.sort((a, b) => {
      const ta = PAGE_TYPE_ORDER.indexOf(a.type);
      const tb = PAGE_TYPE_ORDER.indexOf(b.type);
      return ta !== tb ? ta - tb : a.rel.localeCompare(b.rel);
    });
  }
  return names;
}

/** 按名字取页（同 src 的 resolveName，不带 fromRel） */
export function resolveName(names: NameIndex, name: string, fromType?: PageType): ScannedPage | null {
  const rel = normalizeLinkRel(name);
  if (rel) {
    const exact = names.get(REL_KEY_PREFIX + rel) ?? (!rel.toLowerCase().endsWith('.md') ? names.get(REL_KEY_PREFIX + `${rel}.md`) : undefined);
    if (exact?.[0]) return exact[0];
  }
  const bucket = names.get(normalizeLinkTarget(name));
  if (!bucket || bucket.length === 0) return null;
  return bucket.find((p) => p.type === fromType) ?? bucket[0];
}
