/**
 * wikiLayoutFlag — 「这个 wiki 根是否已迁到主题即文件夹布局」的标记（主题即文件夹 · 批 1）
 *
 * 标记落 settings 表 `wiki_layout_v2_done:<root>`（一次性迁移写，见批 2），这里给一份同步缓存：
 * 拼新主题路径这种同步调用点（topicRelForRoot）不能为它 await 一趟数据库。
 * 缓存在根就绪时（wikiStore.loadRoot / chooseRoot）读一次；读不到、非桌面环境一律按「没迁」处理——
 * 宁可继续走老布局，也不在没迁的库里往新位置写东西。
 */

import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { legacyTopicRelOf, topicRelOf } from './wikiLayout';

export const WIKI_LAYOUT_V2_KEY_PREFIX = 'wiki_layout_v2_done:';

export function wikiLayoutV2Key(root: string): string {
  return `${WIKI_LAYOUT_V2_KEY_PREFIX}${root}`;
}

const cache = new Map<string, boolean>();
const listeners = new Set<() => void>();

/** 订阅「某个根的标记变了」（迁移写完标记后文件监听据此起来）；返回退订函数 */
export function onWikiLayoutV2Changed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setCached(root: string, done: boolean): void {
  const prev = cache.get(root);
  cache.set(root, done);
  if (prev === done) return;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (e) {
      console.warn('[wikiLayoutFlag] listener failed:', e);
    }
  }
}

/** 同步问：这个根已经迁到新布局了吗（缓存里没有 = 还没读过 = 按没迁） */
export function isWikiLayoutV2(root: string | null | undefined): boolean {
  return !!root && cache.get(root) === true;
}

/** 直接改缓存（迁移写完标记后、测试里用） */
export function setWikiLayoutV2Cached(root: string, done: boolean): void {
  setCached(root, done);
}

/** 仅测试用：清空缓存 */
export function __resetWikiLayoutV2Cache(): void {
  cache.clear();
}

/** 从 settings 读一次标记进缓存，返回读到的值 */
export async function loadWikiLayoutV2(root: string): Promise<boolean> {
  let done = false;
  if (isTauri()) {
    try {
      const db = await getDb();
      const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [wikiLayoutV2Key(root)]);
      done = !!rows[0]?.value && rows[0].value !== '0' && rows[0].value !== 'false';
    } catch {
      done = false;
    }
  }
  setCached(root, done);
  return done;
}

/** 写完成标记（批 2 的一次性迁移收尾用），缓存同步更新 */
export async function markWikiLayoutV2Done(root: string): Promise<void> {
  if (isTauri()) {
    const db = await getDb();
    await db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [wikiLayoutV2Key(root), String(Date.now())],
    );
  }
  setCached(root, true);
}

/** 新建主题时它该落在哪：已迁移的根落 `<题>/主题.md`，否则照旧 `questions/<题>.md` */
export function topicRelForRoot(root: string | null | undefined, title: string): string {
  return isWikiLayoutV2(root) ? topicRelOf(title) : legacyTopicRelOf(title);
}
