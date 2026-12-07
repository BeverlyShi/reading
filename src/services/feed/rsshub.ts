/**
 * feed/rsshub.ts — RSSHub 实例地址的读写（界面这边）。`rsshub://` 地址的解析搬进了 core（@reading/core/feeds/rsshub）。
 *
 * 实例地址存在设置 rsshub_instance：定时拉取在知识库服务里跑，服务要读（架构 v2 任务 B2）。
 * 界面同步读的地方（面板输入框初值、预览请求）照旧读 localStorage 里的一份，写的时候两边一起写；
 * 以前只存在 localStorage 的值第一次读时搬进设置（设置里已有值就以设置为准，并回填本机）。
 */
import { configureFeeds } from '@reading/core/feeds/config';
import { DEFAULT_RSSHUB_INSTANCE, normalizeInstance } from '@reading/core/feeds/rsshub';
import { getApi } from '@/services/api';

export { DEFAULT_RSSHUB_INSTANCE, isRssHubUrl, normalizeInstance, resolveFeedUrl } from '@reading/core/feeds/rsshub';

const STORAGE_KEY = 'inbox.rsshubInstance';
const SETTING_KEY = 'rsshub_instance';

function readLocal(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    // 无痕模式/禁用存储时读不到
    return null;
  }
}

function writeLocal(value: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* 存不下就只在本次会话内生效，不值得为它报错 */
  }
}

// 界面里解析 rsshub:// 地址（添加订阅面板的预览）用本机这一份
configureFeeds({ rssHubInstance: () => getRssHubInstance() });

let synced: Promise<void> | null = null;

/** 本机的值与设置对齐一次：设置里有就以设置为准，没有就把本机的搬进去（失败下次再试） */
export function syncRssHubInstance(): Promise<void> {
  synced ??= (async () => {
    const current = await getApi().call('settings.get', { key: SETTING_KEY });
    if (typeof current === 'string' && current) {
      writeLocal(current);
      return;
    }
    const local = readLocal();
    if (local && local !== DEFAULT_RSSHUB_INSTANCE) await getApi().call('settings.set', { key: SETTING_KEY, value: local });
  })().catch(err => {
    synced = null;
    console.warn('[rsshub] sync instance setting failed', err);
  });
  return synced;
}

export function getRssHubInstance(): string {
  return readLocal() || DEFAULT_RSSHUB_INSTANCE;
}

/** 写入并返回规范化后的值——UI 拿它回填输入框，用户就能看见自己那串被收拾成了什么样。 */
export function setRssHubInstance(value: string): string {
  const normalized = normalizeInstance(value);
  writeLocal(normalized);
  void getApi().call('settings.set', { key: SETTING_KEY, value: normalized }).catch(err => {
    console.warn('[rsshub] save instance setting failed', err);
  });
  return normalized;
}
