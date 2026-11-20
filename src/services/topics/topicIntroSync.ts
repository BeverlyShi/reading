/**
 * topicIntroSync — 「主题介绍.md」里的研究状态与主题页页头对齐（格式见 topicIntro）。
 *
 * 两个方向：
 *   · app 里改状态 → 改那一行的括号（topicIntro.syncTopicIntroStatuses，各改状态的地方直接调）；
 *   · 这份文件被改了（外部 agent / 内置助手改了那一行、工作台的主题介绍编辑框保存）→ syncStatusesFromIntro：
 *     逐行解析出状态，和主题页页头比，不同就改页头 status。没写状态的行（老格式）不改；不认识的主题名不管。
 *     这是 app 替用户改写：写盘走 wikiService（自写登记，监听不会再报回来），归属只推指纹（noteAppRewrite），
 *     不算用户编辑也不算 AI 写的，不出审查批注。
 *
 * 外加一次性升级（upgradeTopicIntro）：老格式的行补上当前状态、缺行的主题补一行，每个 wiki 根只跑一次，
 * 完成标记落 settings（`topic_intro_status_upgraded:<根>`），做完提交一次 wiki 的 git。
 */

import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { parsePage, setQuestionStatus, type QuestionStatus } from '@/services/wiki/frontmatter';
import { noteAppRewrite } from '@/services/wiki/pageAttribution';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { commitWiki, readFile, writeFile } from '@/services/wiki/wikiService';
import { dedupeTopicIntro, introEntries, readTopicIntro, updateTopicIntro, upgradeIntroText } from './topicIntro';

/** 改页头 status；页面读不出（原生文档格式不对）原样返回 */
function withStatus(text: string, status: QuestionStatus): string {
  try {
    return setQuestionStatus(text, status);
  } catch {
    return text;
  }
}

/**
 * 按「主题介绍.md」里写的状态改主题页页头，返回改了的主题 rel（调用方刷新这几页、通知开着的编辑器重读）。
 * 文件不在、某一页读写失败都只跳过；不提交 git（调用方收尾统一提交）。
 */
export async function syncStatusesFromIntro(root: string, index: WikiIndex): Promise<string[]> {
  // 先收拾同名的空简介重复行（助手建主题时和 app 自动补的那一行撞车），失败不拦同步
  await dedupeTopicIntro(root).catch(e => console.warn('[topicIntroSync] failed to dedupe intro lines, skipped:', e));
  const text = await readTopicIntro(root);
  if (text === null) return [];
  const entries = introEntries(text);
  const changed: string[] = [];
  for (const page of index.byType.question) {
    const status = entries.get(page.title)?.status;
    if (!status || page.status === status) continue;
    try {
      const before = await readFile(root, page.rel);
      if (parsePage(before).meta.status === status) continue;
      const after = withStatus(before, status);
      if (after === before) continue;
      await writeFile(root, page.rel, after, { commit: false });
      changed.push(page.rel);
      await noteAppRewrite(root, page.rel, { before, after }, snapshot => withStatus(snapshot, status))
        .catch(e => console.warn('[topicIntroSync] failed to sync fingerprint, skipped:', page.rel, e));
    } catch (e) {
      console.warn('[topicIntroSync] failed to sync topic status, skipped:', page.rel, e);
    }
  }
  return changed;
}

// ── 一次性升级 ───────────────────────────────────────────────────────────────

const UPGRADED_KEY_PREFIX = 'topic_intro_status_upgraded:';

export async function topicIntroUpgraded(root: string): Promise<boolean> {
  if (!isTauri()) return true;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [`${UPGRADED_KEY_PREFIX}${root}`]);
  return !!rows[0]?.value;
}

export async function markTopicIntroUpgraded(root: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [`${UPGRADED_KEY_PREFIX}${root}`, String(Date.now())],
  );
}

/**
 * 跑一次升级：每个主题那一行补上当前状态（已经写了状态的不动），缺行的补一行；改了就提交一次 git。
 * 已经跑过（settings 有标记）什么都不做。返回盘上有没有变化。
 */
export async function upgradeTopicIntro(root: string, index: WikiIndex): Promise<boolean> {
  if (await topicIntroUpgraded(root)) return false;
  const topics = index.byType.question.map(page => ({ title: page.title, status: page.status }));
  let changed = false;
  await updateTopicIntro(root, text => {
    const next = upgradeIntroText(text, topics);
    changed = next !== null && next !== text;
    return next;
  });
  await markTopicIntroUpgraded(root);
  if (changed) {
    // i18n-exception: git 提交信息是数据
    await commitWiki(root, undefined, 'wiki: 主题介绍补上研究状态').catch(e => console.warn('[topicIntroSync] commit failed:', e));
  }
  return changed;
}
