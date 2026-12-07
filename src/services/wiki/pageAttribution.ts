/**
 * pageAttribution — wiki 页面的编辑者归属（问题导向知识库 · 批 2d）
 *
 * wiki 文件在磁盘上，主要写入者是外部 agent（Claude Code），应用只是观察者——磁盘不会告诉
 * 我们「这次改动是谁写的」。所以应用自存一份每页内容指纹（wiki_page_state，v98）：
 *   · 应用内保存/新建 → markUserEdit：打「用户」标，同步指纹（自己的写不能再被认成 AI），
 *     审查快照也推到这一版——快照就是「用户上次确认过的全文」，用户自己写的不进审查。
 *   · 扫描对账 → reconcile：指纹变了而又不是应用刚存的那份，就是外部 agent 写的，打「AI」标。
 *     对账不碰快照，外部改动才留得下与快照的差异供审查（见 reviewEngine）。
 * 两个标位只加不减；从磁盘消失的页面留着行不删（批 4 的审查历史还要用）。
 *
 * 库那一侧经契约（架构 v2 任务 B4）：读一行走 pages.reviewState，写走 files.noteLocalChanges（语句在服务里，
 * 与写入命令同一套 core/wikiWrite）。经服务写入命令（pages.write 等）写的页由服务当场记账，不用再调这里。
 * 外部改动的对账（原 reconcile）已在服务的 wiki 索引里做（WikiIndexService.attribute）。
 * 存取走注入的 ports，测试可以换成内存库（拿 core 的 localChangeStatements 造语句）。
 */

import type { LocalChanges } from '@reading/core/wikiWrite/localChanges';
import { getApi } from '@/services/api';
import { isDesktop } from '@/services/env';

/** 一页被谁编辑过。两位都为假的页面在 UI 上什么都不出（静默） */
export interface PageEditors {
  user: boolean;
  ai: boolean;
}

/** rel → 编辑者（限定在当前 wiki 根内） */
export type WikiAttribution = Map<string, PageEditors>;

/** 一页在库里的归属与审查快照（契约 pages.reviewState） */
export interface PageStateView {
  rel: string;
  hash: string;
  editedByUser: boolean;
  editedByAi: boolean;
  reviewSnapshot: string | null;
  reviewedAt: number | null;
}

/** 归属与审查要的两件库操作——产品侧经契约，测试侧喂内存表 */
export interface PageAttributionPorts {
  reviewState: (root: string, rel: string) => Promise<PageStateView | null>;
  noteLocalChanges: (root: string, changes: LocalChanges) => Promise<void>;
}

/** 产品侧 ports：非桌面环境下读空写空，归属整块静默缺席。root 由服务按它当前的根定，这里不传 */
export function createPageAttributionPorts(): PageAttributionPorts {
  return {
    reviewState: async (_root, rel) => (isDesktop() ? getApi().call('pages.reviewState', { rel }) : null),
    noteLocalChanges: async (_root, changes) => {
      if (!isDesktop()) return;
      await getApi().call('files.noteLocalChanges', changes);
    },
  };
}

/** 内容指纹：SHA-256 十六进制。Electron 与 vitest 都有 crypto.subtle */
export async function hashContent(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 应用内保存/新建一页：打「用户」标并把指纹推到刚写下去的内容——服务的对账看到
 * 指纹没变，就不会把用户自己的保存误判成 AI 写的。审查快照同步推到这一版。已有的「AI」标不动。
 */
export async function markUserEdit(
  root: string,
  rel: string,
  content: string,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  await ports.noteLocalChanges(root, { userEdits: [{ rel, content }] });
}

/**
 * 一批纯挪动（relocate：文件或文件夹，文件夹按前缀整体改）：旧 rel 的行整行搬到新 rel 下，内容没变，
 * 指纹与审查快照原样带走，旧行删掉；新 rel 上已经有行的，编辑者两个标位取并集。
 * 落在里面的原文位置（books.rel_path，指着 wiki 里副本的 file_path）同一个事务里换前缀。
 */
export async function moveRelStates(
  root: string,
  moves: ReadonlyArray<{ from: string; to: string }>,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  const real = moves.filter(move => move.from !== move.to);
  if (real.length === 0) return;
  await ports.noteLocalChanges(root, { moves: real.map(({ from, to }) => ({ from, to })) });
}

/** 这些文件 / 文件夹删掉了：落在里面的原文位置置空（书留在库里）。页面状态留着 */
export async function clearRemovedLocations(
  root: string,
  rels: readonly string[],
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  if (rels.length === 0) return;
  await ports.noteLocalChanges(root, { removed: [...rels] });
}

/**
 * 应用替用户改写了一页（迁移时改链接）：既不是用户编辑也不是 AI 写的，标位都不动。
 * 指纹正是改写前那一版的就推到改写后；审查快照用同一个改写函数过一遍，审查条目不因这次改写多出一条。
 * 没有行就不写（交给对账）。
 */
export async function noteAppRewrite(
  root: string,
  rel: string,
  content: { before: string; after: string },
  rewriteSnapshot: (snapshot: string) => string,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  const row = await ports.reviewState(root, rel);
  if (!row) return;
  const snapshot = row.reviewSnapshot === null ? null : rewriteSnapshot(row.reviewSnapshot);
  await ports.noteLocalChanges(root, {
    appRewrites: [{ rel, before: content.before, after: content.after, ...(snapshot !== null ? { snapshot } : {}) }],
  });
}
