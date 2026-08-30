/**
 * wikiIndex — 全库内存索引（问题导向知识库 · 批 2a）
 *
 * 把 wiki 根四个目录（questions / sources / concepts / entities）下的 .md 全读一遍，
 * 解析页头与正文链接，算出「每页是什么 + 链到谁 + 被谁链」。零新增存储，纯内存，
 * 每次 refresh 全量重建（页面数量级几百，重建比增量维护便宜也不会漂）。
 *
 * 页面类型由目录决定；`log.md`、`CLAUDE.md` 与四目录之外的一切（含旧口径遗留的
 * `analyses/`）一律忽略，不报错。IO 走注入的 ports，测试直接喂内存数据（参照
 * packages/core 的 retrieval ports 风格）。
 */

import { parsePage, type QuestionStatus, type WikiRelations } from './frontmatter';
import { extractLinks, normalizeLinkTarget } from './links';
import { listTree, readFile, type WikiEntry } from './wikiService';

export type WikiPageType = 'question' | 'source' | 'concept' | 'entity';

/** 目录 → 页面类型；数组顺序同时是跨目录重名时的裁决顺序 */
const DIR_TYPES: Array<[string, WikiPageType]> = [
  ['questions', 'question'],
  ['sources', 'source'],
  ['concepts', 'concept'],
  ['entities', 'entity'],
];

/** 重名裁决用的类型优先级——建索引与视图层解析链接共用同一份顺序 */
export const PAGE_TYPE_ORDER: WikiPageType[] = DIR_TYPES.map(([, t]) => t);

const IGNORED_NAMES = ['log.md', 'CLAUDE.md'];

export interface WikiPage {
  rel: string;
  type: WikiPageType;
  /** 文件名去扩展名——链接与展示都用它 */
  title: string;
  status: QuestionStatus;
  createdAt: string | null;
  /** 文件修改时间（毫秒），来自列树；取不到就只剩 createdAt 可显示 */
  mtimeMs: number | null;
  mergedFrom: string[];
  relations: WikiRelations;
  bookId: string | null;
  /** 正文链接里解析成功的目标（rel） */
  outLinks: string[];
  /** 正文里链到但库中找不到的名字（保留原名） */
  danglingLinks: string[];
}

export interface WikiIndex {
  byRel: Map<string, WikiPage>;
  byType: Record<WikiPageType, WikiPage[]>;
  /** rel → 链到它的页面 rel[]（正文 outLinks + relations 一起反推） */
  backlinks: Map<string, string[]>;
  bookIdToSource: Map<string, string>;
  warnings: string[];
}

/** 索引要的两件 IO——产品侧接 Tauri 命令，测试侧喂内存数据 */
export interface WikiIndexPorts {
  listTree: () => Promise<WikiEntry[]>;
  readFile: (rel: string) => Promise<string>;
}

export function emptyWikiIndex(): WikiIndex {
  return {
    byRel: new Map(),
    byType: { question: [], source: [], concept: [], entity: [] },
    backlinks: new Map(),
    bookIdToSource: new Map(),
    warnings: [],
  };
}

/** 产品侧 ports：磁盘操作全走 Rust 命令（非桌面环境下 listTree 返回空，索引即空） */
export function createWikiIndexPorts(root: string): WikiIndexPorts {
  return {
    listTree: () => listTree(root),
    readFile: (rel: string) => readFile(root, rel),
  };
}

/** 四目录之内的 .md 才进索引；固定页与目录外的一切忽略 */
export function pageTypeOf(rel: string): WikiPageType | null {
  if (!rel.toLowerCase().endsWith('.md')) return null;
  const name = rel.split('/').pop() ?? '';
  if (IGNORED_NAMES.includes(name)) return null;
  const dir = rel.split('/')[0];
  return DIR_TYPES.find(([d]) => d === dir)?.[1] ?? null;
}

function titleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

/**
 * 全量重建索引。读失败的单个文件跳过并留 warning，不影响其余页面。
 */
export async function buildWikiIndex(ports: WikiIndexPorts): Promise<WikiIndex> {
  const index = emptyWikiIndex();
  const tree = await ports.listTree().catch(() => [] as WikiEntry[]);
  const files = tree.filter(e => !e.isDir && pageTypeOf(e.relPath) !== null);

  const texts = await Promise.all(files.map(async f => {
    try {
      return { rel: f.relPath, mtimeMs: f.mtimeMs ?? null, text: await ports.readFile(f.relPath) };
    } catch {
      return { rel: f.relPath, mtimeMs: f.mtimeMs ?? null, text: null };
    }
  }));

  // 第一遍：解析每页的页头与链接名（链接此时还是名字，全库齐了才能解析成 rel）
  const rawLinks = new Map<string, string[]>();
  for (const { rel, mtimeMs, text } of texts) {
    if (text === null) {
      index.warnings.push(`${rel}: 读取失败，已跳过`);
      continue;
    }
    const type = pageTypeOf(rel)!;
    const parsed = parsePage(text);
    for (const w of parsed.warnings) index.warnings.push(`${rel}: ${w}`);
    const page: WikiPage = {
      rel,
      type,
      title: titleOf(rel),
      status: parsed.meta.status,
      createdAt: parsed.meta.createdAt,
      mtimeMs,
      mergedFrom: parsed.meta.mergedFrom,
      relations: parsed.meta.relations,
      bookId: parsed.meta.bookId,
      outLinks: [],
      danglingLinks: [],
    };
    index.byRel.set(rel, page);
    index.byType[type].push(page);
    rawLinks.set(rel, extractLinks(parsed.body));
    if (page.type === 'source' && page.bookId && !index.bookIdToSource.has(page.bookId)) {
      index.bookIdToSource.set(page.bookId, rel);
    }
  }

  for (const list of Object.values(index.byType)) {
    list.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  }

  // 第二遍：名字 → rel。同目录优先，其次按 questions→sources→concepts→entities 取第一个。
  const byName = new Map<string, WikiPage[]>();
  for (const page of index.byRel.values()) {
    const bucket = byName.get(page.title);
    if (bucket) bucket.push(page);
    else byName.set(page.title, [page]);
  }
  for (const bucket of byName.values()) {
    bucket.sort((a, b) => {
      const ta = DIR_TYPES.findIndex(([, t]) => t === a.type);
      const tb = DIR_TYPES.findIndex(([, t]) => t === b.type);
      return ta !== tb ? ta - tb : a.rel.localeCompare(b.rel);
    });
  }
  const warnedNames = new Set<string>();
  const resolve = (name: string, from: WikiPage): string | null => {
    const bucket = byName.get(normalizeLinkTarget(name));
    if (!bucket || bucket.length === 0) return null;
    const hit = bucket.find(p => p.type === from.type) ?? bucket[0];
    if (bucket.length > 1 && !warnedNames.has(name)) {
      warnedNames.add(name);
      index.warnings.push(`「${name}」跨目录重名（${bucket.map(p => p.rel).join(' / ')}），按同目录优先解析`);
    }
    return hit.rel;
  };

  // 第三遍：落 outLinks / 悬空链接，并由 outLinks + relations 一起反推入链
  const backlinks = new Map<string, Set<string>>();
  const addBacklink = (target: string, from: string) => {
    if (target === from) return; // 自引不算入链
    const set = backlinks.get(target);
    if (set) set.add(from);
    else backlinks.set(target, new Set([from]));
  };

  for (const page of index.byRel.values()) {
    for (const name of rawLinks.get(page.rel) ?? []) {
      const target = resolve(name, page);
      if (target) {
        if (!page.outLinks.includes(target)) page.outLinks.push(target);
        addBacklink(target, page.rel);
      } else if (!page.danglingLinks.includes(name)) {
        page.danglingLinks.push(name);
      }
    }
    const related = [
      ...page.relations.parent,
      ...page.relations.children,
      ...page.relations.related,
      ...page.relations.dependsOn,
      ...page.relations.conflictsWith,
    ];
    for (const name of related) {
      const target = resolve(name, page);
      if (target) addBacklink(target, page.rel);
    }
  }

  for (const [rel, set] of backlinks) {
    index.backlinks.set(rel, [...set].sort((a, b) => a.localeCompare(b)));
  }

  return index;
}
