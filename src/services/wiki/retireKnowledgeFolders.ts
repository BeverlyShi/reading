/**
 * retireKnowledgeFolders — 退役主题里固定的「概念与实体」文件夹（每个 wiki 根一次性跑一回）。
 *
 * 概念 / 实体现在是普通文件，类型只看页头 `type`，放在哪都一样。存量要理顺三件事：
 *   1. 老文件夹里没写 type 的页（以前「不写按概念算」）补上 `type: concept`，否则会变成总结；
 *   2. 空的老文件夹删掉（只剩 .gitkeep 也算空），有内容的留着，从此就是普通文件夹，里面的东西不搬；
 *   3. CLAUDE.md 里「概念放固定文件夹」那几句换成新规则（用户改过别处不要紧，只换这几句；句子不在就不动）。
 *
 * 只能跑一次：跑完之后老文件夹就是普通文件夹，用户可能往里放总结，再跑会把总结改成概念。所以完成标记落 settings。
 */

import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { parsePage, setFrontmatterScalar } from './frontmatter';
import type { WikiLayoutMigrationPorts } from './migrateWikiLayout';
import { INBOX_DIR, KNOWLEDGE_SUBDIR, topicDirsOfTree } from './wikiLayout';

const RETIRED_KEY_PREFIX = 'wiki_knowledge_folders_retired:';

export async function knowledgeFoldersRetired(root: string): Promise<boolean> {
  if (!isTauri()) return true;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [`${RETIRED_KEY_PREFIX}${root}`]);
  return !!rows[0]?.value;
}

export async function markKnowledgeFoldersRetired(root: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [`${RETIRED_KEY_PREFIX}${root}`, String(Date.now())],
  );
}

/** CLAUDE.md 里要换掉的老句子 → 新句子（前几条是新版规范的原文，后两条是迁移时插在开头的说明） */
const CLAUDE_RULE_REWRITES: ReadonlyArray<readonly [string, string]> = [
  [
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '`<主题>/概念与实体/`：每个主题固定一个。概念页与实体页放这里，页头写 `type: concept` 或 `type: entity`（不写按概念算）。',
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '概念页与实体页：放在主题文件夹里的任意位置（根目录或子文件夹都行），页头必须写 `type: concept` 或 `type: entity`，不写会被当成总结。',
  ],
  [
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '`主题.tiptap.json` and `概念与实体/` below are fixed names the app reads — keep them exactly as they are, never translate them.',
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '`主题.tiptap.json` is a fixed name the app reads — keep it exactly as it is, never translate it.',
  ],
  [
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '`<topic>/概念与实体/` (concepts & entities): one fixed subfolder per topic. Concept and entity pages go here, with `type: concept` or `type: entity` in the header (no type counts as a concept).',
    'Concept and entity pages: put them anywhere inside the topic folder (its root or a subfolder). The header must have `type: concept` or `type: entity`; without it the page counts as a summary.',
  ],
  [
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '概念与实体放在 `<主题>/概念与实体/`，页头写 `type: concept` 或 `type: entity`。',
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    '概念与实体放在主题文件夹里的任意位置，页头必须写 `type: concept` 或 `type: entity`，不写会被当成总结。',
  ],
  [
    // i18n-exception: 写进用户 wiki 的规范文件（落盘数据）
    'Concepts and entities live in `<topic>/概念与实体/` with `type: concept` or `type: entity` in the header.',
    'Concepts and entities can sit anywhere inside the topic folder; the header must have `type: concept` or `type: entity`, otherwise the page counts as a summary.',
  ],
];

/** 换掉老规则后的 CLAUDE.md；没有要换的返回 null */
export function retiredClaudeMd(text: string): string | null {
  let next = text;
  for (const [from, to] of CLAUDE_RULE_REWRITES) next = next.split(from).join(to);
  return next === text ? null : next;
}

/** 老文件夹里这一页该补的页头；不用改返回 null。与退役前的判断口径一致：只有 source 不是页面、entity 是实体，其余都算概念 */
export function retiredPageText(text: string): string | null {
  const type = parsePage(text).meta.type?.trim().toLowerCase();
  if (type === 'source' || type === 'entity' || type === 'concept') return null;
  return setFrontmatterScalar(text, 'type', 'concept');
}

export type RetireKnowledgeFoldersPorts = Pick<WikiLayoutMigrationPorts, 'listTree' | 'readFile' | 'writeFile' | 'removeEmptyDir' | 'commit'>;

/** 跑一趟清理，返回盘上有没有变化 */
export async function retireKnowledgeFolders(ports: RetireKnowledgeFoldersPorts): Promise<boolean> {
  const tree = await ports.listTree();
  const oldFolders = [...topicDirsOfTree(tree), INBOX_DIR].map(dir => `${dir}/${KNOWLEDGE_SUBDIR}`);
  let changed = false;

  for (const folder of oldFolders) {
    if (!tree.some(entry => entry.isDir && entry.relPath === folder)) continue;
    for (const entry of tree) {
      if (entry.isDir || !entry.relPath.startsWith(`${folder}/`) || !/\.md$/i.test(entry.relPath)) continue;
      const next = retiredPageText(await ports.readFile(entry.relPath));
      if (next === null) continue;
      await ports.writeFile(entry.relPath, next);
      changed = true;
    }
    if (await ports.removeEmptyDir(folder)) changed = true;
  }

  const claude = await ports.readFile('CLAUDE.md').catch(() => null);
  const nextClaude = claude === null ? null : retiredClaudeMd(claude);
  if (nextClaude !== null) {
    await ports.writeFile('CLAUDE.md', nextClaude);
    changed = true;
  }

  // i18n-exception: git 提交信息是数据
  if (changed) await ports.commit('wiki: 概念与实体不再是固定文件夹');
  return changed;
}
