/**
 * setBooksTopics — 资料的主题归属写入口（放进主题弹窗、阅读器页头、MCP、删除资料共用）。
 *
 * 单一归属：一份资料只属于一个主题，所以「放进主题」一律走 moveBooksToTopic（从原主题摘掉再放进目标）；
 * setBooksTopics 只剩「移出」与撤销的反向执行在用，addRels 至多一个。
 *
 * 只改主题页头的 `book_ids`（定点写入，页头其余字段与正文逐字节保留）；移出时顺手删掉原生信封里
 * `materials.placements` 的对应项，免得主题资料栏里留一个指向已移出资料的文件夹位置。
 * 正文里的 `[[book:]]` 引用不动——那是用户写下的内容，只是引用，不算归属。
 *
 * 每个主题读一次、写一次、记一次人工编辑；全部写完才刷新索引。返回每个主题实际发生的变化，
 * 撤销交给 revertBooksTopics 反向执行（只撤这次真的改了的那几项，不回写整份旧文）。
 *
 * 主题即文件夹布局：归属就是原文文件所在的文件夹，不写页头 book_ids——放进主题 = 把原文文件（连同旁边的摘录页）
 * 挪进那个主题文件夹，移出 / 移回未归类 = 挪到 `待整理/`（bookFolders.moveBooksToFolder 经 relocate）。
 * 返回的变化带上 moves（挪了哪几个文件），撤销就是挪回去。
 */

import { parsePage, setQuestionBookIds } from '@/services/wiki/frontmatter';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { readFile, writeFile } from '@/services/wiki/wikiService';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { importDestDir, isFolderLayout, moveBooksToFolder, undoBookMoves } from '@/services/sources/bookFolders';
import type { RelMove } from '@/services/wiki/relocate';
import { INBOX_DIR } from '@/services/wiki/wikiLayout';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import i18n from '@/i18n';

/** 一个主题这次实际发生的变化 */
export interface TopicBooksChange {
  rel: string;
  /** 新写进 book_ids 的书（原本就在的不算） */
  added: string[];
  /** 从 book_ids 摘掉的书（原本就不在的不算） */
  removed: string[];
  /** 被删掉的资料文件夹位置：placement 键 → 原文件夹 id */
  placements: Record<string, string | null>;
  /**
   * 新布局：这一项是挪文件不是改页头，moves 是挪成的原文（撤销 = 挪回去）。
   * 只为提示「从哪个主题移过来」的那几项 moves 为空数组。老布局没有这个键。
   */
  moves?: RelMove[];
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

type TopicPlan = Array<{ rel: string; add: string[]; remove: string[] }>;

/**
 * 按计划逐个主题落盘，中途撞上写失败就抛错，已写的不回滚（每一步都是合法状态），
 * 但仍会刷新一次索引，界面与磁盘保持一致。
 */
async function applyPlan(root: string, plan: TopicPlan): Promise<TopicBooksChange[]> {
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

/**
 * 把 bookIds 移出 removeRels 的每个主题（放进 addRels 只为兼容，至多一个——要放进主题用 moveBooksToTopic）。
 * 同一个主题同时出现在两边时按移出处理。
 */
export async function setBooksTopics(
  root: string,
  bookIds: string[],
  addRels: string[],
  removeRels: string[],
): Promise<TopicBooksChange[]> {
  const ids = [...new Set(bookIds)];
  const removeSet = new Set(removeRels);
  const adding = [...new Set(addRels)].filter(rel => !removeSet.has(rel));
  if (adding.length > 1) throw new Error(i18n.t('topics:errors.oneTopicPerSource'));
  if (isFolderLayout(root)) {
    if (adding.length === 1) return moveBooksToTopic(root, ids, adding[0]);
    // 移出：只挪确实在这些主题文件夹里的书，挪去待整理
    const bookTopics = buildBookTopicIndex(useWikiIndexStore.getState().index);
    const leaving = ids.filter(id => (bookTopics.get(id) ?? []).some(rel => removeSet.has(rel)));
    return moveFolderBooks(root, leaving, null, bookTopics);
  }
  return applyPlan(root, [
    ...adding.map(rel => ({ rel, add: ids, remove: [] as string[] })),
    ...[...removeSet].map(rel => ({ rel, add: [] as string[], remove: ids })),
  ]);
}

/**
 * 把一批资料移到 targetRel 这个主题：从当前收着它们的其他主题的 book_ids 里摘掉，再放进 targetRel；
 * targetRel 为 null = 移回未归类。已经只在 targetRel 里的书不产生写入。返回值交给 revertBooksTopics 撤销。
 */
export async function moveBooksToTopic(
  root: string,
  bookIds: string[],
  targetRel: string | null,
): Promise<TopicBooksChange[]> {
  const ids = [...new Set(bookIds)];
  const bookTopics = buildBookTopicIndex(useWikiIndexStore.getState().index);
  if (isFolderLayout(root)) return moveFolderBooks(root, ids, targetRel, bookTopics);
  const removeFrom = new Map<string, string[]>();
  for (const id of ids) {
    for (const rel of bookTopics.get(id) ?? []) {
      if (rel === targetRel) continue;
      const list = removeFrom.get(rel);
      if (list) list.push(id);
      else removeFrom.set(rel, [id]);
    }
  }
  return applyPlan(root, [
    ...[...removeFrom].map(([rel, remove]) => ({ rel, add: [] as string[], remove })),
    ...(targetRel ? [{ rel: targetRel, add: ids, remove: [] as string[] }] : []),
  ]);
}

/**
 * 新布局的「放进主题 / 移回未归类」：把原文文件挪进 targetRel 的主题文件夹（null = 待整理）。
 * 返回一项带 moves 的目标变化（撤销用），外加每个原主题一项只记 removed 的变化（提示「从别的主题移过来」用）。
 */
async function moveFolderBooks(
  root: string,
  ids: string[],
  targetRel: string | null,
  bookTopics: Map<string, string[]>,
): Promise<TopicBooksChange[]> {
  if (ids.length === 0) return [];
  const dest = importDestDir(targetRel);
  const moves = await moveBooksToFolder(root, ids, dest, { keepWithin: dest });
  if (moves.length === 0) return [];
  const movedIds = moves.map(move => move.bookId);
  const removedFrom = new Map<string, string[]>();
  for (const id of movedIds) {
    for (const rel of bookTopics.get(id) ?? []) {
      if (rel === targetRel) continue;
      const list = removedFrom.get(rel);
      if (list) list.push(id);
      else removedFrom.set(rel, [id]);
    }
  }
  return [
    { rel: targetRel ?? INBOX_DIR, added: targetRel ? movedIds : [], removed: [], placements: {}, moves: moves.map(({ from, to }) => ({ from, to })) },
    ...[...removedFrom].map(([rel, removed]) => ({ rel, added: [] as string[], removed, placements: {}, moves: [] as RelMove[] })),
  ];
}

/** 撤销 setBooksTopics / moveBooksToTopic：加进去的摘掉，摘掉的加回来，删掉的文件夹位置在文件夹还在时放回去 */
export async function revertBooksTopics(root: string, changes: TopicBooksChange[]): Promise<void> {
  // 新布局的那几项是挪文件：挪回去（只记 removed 的提示项没有 moves，跳过）
  const fileMoves = changes.flatMap(change => change.moves ?? []);
  if (fileMoves.length > 0) await undoBookMoves(root, fileMoves);
  if (changes.every(change => change.moves !== undefined)) return;
  try {
    for (const change of changes) {
      if (change.moves !== undefined) continue;
      const result = applyToTopic(await readFile(root, change.rel), change.removed, change.added, change.placements);
      if (result) await writeTopic(root, change.rel, result.text);
    }
  } finally {
    await useWikiIndexStore.getState().refresh().catch(() => { /* 刷新失败等下次聚焦兜底 */ });
  }
}
