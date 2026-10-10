/**
 * legacyGroups — 合并前书库里的旧分组（SQLite `topics` 表 + `books.topic_id`）转成主题。
 *
 * 旧表不删、MCP 不改，这里只读。用户在首页横幅里勾选后，每组新建一个「未解答」主题，
 * 组里的书写进页头 book_ids；与现有主题重名的跳过。横幅「已迁移 / 以后再说」按 wiki 根
 * 记在 localStorage，丢了只是横幅再出现一次。
 */

import { getAllTopics } from '@/services/bookService';
import { pageTypeOf } from '@/services/wiki/wikiIndex';
import { listTree, seedWiki } from '@/services/wiki/wikiService';
import { useBookStore } from '@/stores/bookStore';
import { createTopicFile } from './createTopic';

export interface LegacyGroup {
  id: string;
  name: string;
  bookIds: string[];
}

/** 全部旧分组（含空组），顺序同 getAllTopics（新建的在前） */
export async function legacyGroups(): Promise<LegacyGroup[]> {
  const topics = await getAllTopics();
  const books = useBookStore.getState().books;
  return topics.map(topic => ({
    id: topic.id,
    name: topic.name,
    bookIds: books.filter(book => book.topicId === topic.id).map(book => book.id),
  }));
}

/** 组名 → 主题标题：文件名非法字符换成空格，去掉首尾空白与打头的点 */
export function legacyGroupTitle(name: string): string {
  return name.replace(/[/\\:*?"<>|]/g, ' ').trim().replace(/^\.+/, '').trim();
}

/**
 * 每组新建一个未解答主题。与现有主题（含本批前面刚建的）同名、或组名清洗后为空的，计入 skipped。
 * 某个文件落盘失败直接抛错，已建好的主题留着（都是合法主题，不回滚）。
 */
export async function migrateLegacyGroups(
  root: string,
  groups: LegacyGroup[],
): Promise<{ createdRels: string[]; skipped: number }> {
  const existing = new Set(
    (await listTree(root))
      .filter(entry => !entry.isDir && pageTypeOf(entry.relPath) === 'question')
      .map(entry => (entry.relPath.split('/').pop() ?? '').replace(/\.md$/i, '')),
  );
  await seedWiki(root);
  const createdRels: string[] = [];
  let skipped = 0;
  for (const group of groups) {
    const title = legacyGroupTitle(group.name);
    if (!title || existing.has(title)) { skipped++; continue; }
    existing.add(title);
    // i18n-exception: 主题状态是落盘的 frontmatter 值
    createdRels.push(await createTopicFile(root, title, '未解答', group.bookIds, { seed: false }));
  }
  return { createdRels, skipped };
}

// ── 横幅标记 ──────────────────────────────────────────────────────────────

export const LEGACY_GROUPS_KEY = 'wenji.legacyGroups';

export type LegacyGroupsMark = 'migrated' | 'dismissed';

function readMarks(): Record<string, LegacyGroupsMark> {
  try {
    const raw = localStorage.getItem(LEGACY_GROUPS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const marks: Record<string, LegacyGroupsMark> = {};
    for (const [root, mark] of Object.entries(parsed)) {
      if (mark === 'migrated' || mark === 'dismissed') marks[root] = mark;
    }
    return marks;
  } catch {
    return {};
  }
}

export function readLegacyGroupsMark(root: string): LegacyGroupsMark | null {
  return readMarks()[root] ?? null;
}

/** mark 为 null = 清掉标记（撤销用） */
export function writeLegacyGroupsMark(root: string, mark: LegacyGroupsMark | null) {
  const marks = readMarks();
  if (mark) marks[root] = mark;
  else delete marks[root];
  try {
    localStorage.setItem(LEGACY_GROUPS_KEY, JSON.stringify(marks));
  } catch {
    // 写不进去就只记这一程
  }
}
