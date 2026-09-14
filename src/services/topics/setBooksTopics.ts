/**
 * setBooksTopics — 把一批资料放进 / 移出若干主题（放进主题弹窗、删除资料共用）。
 *
 * 只改主题页头的 `book_ids`（定点写入，页头其余字段与正文逐字节保留）；移出时顺手删掉原生信封里
 * `materials.placements` 的对应项，免得主题资料栏里留一个指向已移出资料的文件夹位置。
 * 正文里的 `[[book:]]` 引用不动——那是用户写下的内容，移出后仍按归属口径算在主题里。
 *
 * 每个主题读一次、写一次、记一次人工编辑；全部写完才刷新索引。返回每个主题实际发生的变化，
 * 撤销交给 revertBooksTopics 反向执行（只撤这次真的改了的那几项，不回写整份旧文）。
 */

import { parsePage, setQuestionBookIds } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';

/** 一个主题这次实际发生的变化 */
export interface TopicBooksChange {
  rel: string;
  /** 新写进 book_ids 的书（原本就在的不算） */
  added: string[];
  /** 从 book_ids 摘掉的书（原本就不在的不算） */
  removed: string[];
  /** 被删掉的资料文件夹位置：placement 键 → 原文件夹 id */
  placements: Record<string, string | null>;
}

const placementKey = (bookId: string) => `book:${bookId}`;

/** 对一个主题的文本做增删；没有任何变化时返回 null（不写盘） */
function applyToTopic(
  text: string,
  add: string[],
  remove: string[],
  restorePlacements: Record<string, string | null> = {},
): { text: string; added: string[]; removed: string[]; placements: Record<string, string | null> } | null {
  const current = parsePage(text).meta.bookIds;
  const added = add.filter(id => !current.includes(id));
  const removed = remove.filter(id => current.includes(id));
  let next = added.length || removed.length
    ? setQuestionBookIds(text, [...current.filter(id => !removed.includes(id)), ...added])
    : text;

  const placements: Record<string, string | null> = {};
  const native = parseNativeTopic(next);
  if (native) {
    const materials = native.materials;
    const restoring = Object.entries(restorePlacements)
      .filter(([, folderId]) => folderId === null || materials?.folders.some(folder => folder.id === folderId));
    const dropping = materials ? remove.map(placementKey).filter(key => Object.prototype.hasOwnProperty.call(materials.placements, key)) : [];
    if (materials && (dropping.length || restoring.length)) {
      const nextPlacements = { ...materials.placements };
      for (const key of dropping) {
        placements[key] = nextPlacements[key];
        delete nextPlacements[key];
      }
      for (const [key, folderId] of restoring) nextPlacements[key] = folderId;
      next = serializeNativeTopic({ ...native, materials: { ...materials, placements: nextPlacements } });
    }
  }

  if (next === text) return null;
  return { text: next, added, removed, placements };
}

async function writeTopic(root: string, rel: string, text: string) {
  await writeFile(root, rel, text);
  await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响写入 */ });
}

/**
 * 把 bookIds 放进 addRels 的每个主题、移出 removeRels 的每个主题。
 * 同一个主题同时出现在两边时按移出处理。中途某个主题写失败就抛错，已写的不回滚（每一步都是合法状态），
 * 但仍会刷新一次索引，界面与磁盘保持一致。
 */
export async function setBooksTopics(
  root: string,
  bookIds: string[],
  addRels: string[],
  removeRels: string[],
): Promise<TopicBooksChange[]> {
  const ids = [...new Set(bookIds)];
  const removeSet = new Set(removeRels);
  const plan = [
    ...[...new Set(addRels)].filter(rel => !removeSet.has(rel)).map(rel => ({ rel, add: ids, remove: [] as string[] })),
    ...[...removeSet].map(rel => ({ rel, add: [] as string[], remove: ids })),
  ];
  const changes: TopicBooksChange[] = [];
  try {
    for (const { rel, add, remove } of plan) {
      const result = applyToTopic(await readFile(root, rel), add, remove);
      if (!result) continue;
      await writeTopic(root, rel, result.text);
      changes.push({ rel, added: result.added, removed: result.removed, placements: result.placements });
    }
  } finally {
    await useWikiIndexStore.getState().refresh().catch(() => { /* 刷新失败等下次聚焦兜底 */ });
  }
  return changes;
}

/** 撤销 setBooksTopics：加进去的摘掉，摘掉的加回来，删掉的文件夹位置在文件夹还在时放回去 */
export async function revertBooksTopics(root: string, changes: TopicBooksChange[]): Promise<void> {
  try {
    for (const change of changes) {
      const result = applyToTopic(await readFile(root, change.rel), change.removed, change.added, change.placements);
      if (result) await writeTopic(root, change.rel, result.text);
    }
  } finally {
    await useWikiIndexStore.getState().refresh().catch(() => { /* 刷新失败等下次聚焦兜底 */ });
  }
}
