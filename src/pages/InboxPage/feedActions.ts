/**
 * feedActions — 订阅源与消息的批量动作（订阅页表格化方案 §6–9）：表格行 ⋯、所在主题 chip、底部浮条、正文页共用。
 *
 * 每个动作都走 inboxStore 的乐观更新（失败时 store 已回滚并报错，这里就不再报成功），成功后弹 sonner toast，
 * 带「撤销」：移动主题（移回各自原来的主题）、新建主题并移入（移回 + 删掉这个新主题）、暂停 / 恢复（恢复各自原来的
 * enabled）、标记已看（把这次被改的条目恢复成 unseen）、删除消息（恢复各条删除前的状态）。
 * 取消订阅会删条目，不在这里——走确认框（DeleteFeedDialog）；批量收录走收录那条路（CollectControls 的 collectItems）。
 */
import { toast } from 'sonner';
import { useInboxStore } from '@/stores/inboxStore';
import { UNFILED_FOLDER_NAME } from '@/services/feed/feedTable';
import type { FeedItemStatus } from '@/services/feed/types';

const UNDO = '撤销';

/** 按原值分组逐组写回：一批源原先各在各的主题 / 各有各的开关，撤销要各回各家。 */
function groupByValue<T>(before: Map<string, T>): Map<T, string[]> {
  const groups = new Map<T, string[]>();
  for (const [id, value] of before) {
    const ids = groups.get(value);
    if (ids) ids.push(id); else groups.set(value, [id]);
  }
  return groups;
}

/** 一批条目各自现在的状态（撤销要各回各的）。 */
function itemSnapshot(itemIds: string[]): Map<string, FeedItemStatus> {
  const wanted = new Set(itemIds);
  return new Map(useInboxStore.getState().items.filter(i => wanted.has(i.id)).map(i => [i.id, i.status]));
}

function snapshot<T>(feedIds: string[], pick: (feed: { folderId: string | null; enabled: boolean }) => T): Map<string, T> {
  const wanted = new Set(feedIds);
  return new Map(useInboxStore.getState().feeds.filter(f => wanted.has(f.id)).map(f => [f.id, pick(f)]));
}

async function restoreFolders(before: Map<string, string | null>) {
  for (const [folderId, ids] of groupByValue(before)) {
    await useInboxStore.getState().setFeedsFolder(ids, folderId);
  }
}

/** 移到另一个主题（null = 未分类）。 */
export async function moveFeeds(feedIds: string[], folderId: string | null) {
  if (!feedIds.length) return;
  const store = useInboxStore.getState();
  const before = snapshot(feedIds, f => f.folderId);
  if (!(await store.setFeedsFolder(feedIds, folderId))) return;
  const name = folderId === null
    ? UNFILED_FOLDER_NAME
    : useInboxStore.getState().folders.find(f => f.id === folderId)?.name ?? UNFILED_FOLDER_NAME;
  toast(`已移动到「${name}」`, { action: { label: UNDO, onClick: () => void restoreFolders(before) } });
}

/** 新建主题（排在最后，侧栏立刻出现）并把这些源移进去。 */
export async function createTopicAndMove(feedIds: string[], name: string) {
  if (!feedIds.length) return;
  const store = useInboxStore.getState();
  const before = snapshot(feedIds, f => f.folderId);
  let folderId: string;
  let folderName: string;
  try {
    const folder = await store.createFolder(name);
    folderId = folder.id;
    folderName = folder.name;
  } catch (e) {
    toast.error(e instanceof Error ? `新建主题失败：${e.message}` : '新建主题失败，请重试');
    return;
  }
  if (!(await useInboxStore.getState().setFeedsFolder(feedIds, folderId))) {
    await useInboxStore.getState().deleteFolder(folderId).catch(() => {});
    return;
  }
  toast(`已新建主题「${folderName}」，并把订阅源移了进去`, {
    action: {
      label: UNDO,
      onClick: () => void (async () => {
        await restoreFolders(before);
        await useInboxStore.getState().deleteFolder(folderId);
      })(),
    },
  });
}

/** 暂停 / 恢复更新：选中的全都已暂停 → 恢复；否则全部暂停。 */
export async function toggleFeedsPaused(feedIds: string[]) {
  if (!feedIds.length) return;
  const before = snapshot(feedIds, f => f.enabled);
  const enabled = [...before.values()].every(on => !on);
  if (!(await useInboxStore.getState().setFeedsEnabled(feedIds, enabled))) return;
  toast(enabled ? '已恢复更新' : '已暂停更新，暂停期间不再拉取新消息', {
    action: {
      label: UNDO,
      onClick: () => void (async () => {
        for (const [on, ids] of groupByValue(before)) await useInboxStore.getState().setFeedsEnabled(ids, on);
      })(),
    },
  });
}

/** 这些源的全部未看都标成已看（不受时间筛选限制）。 */
export async function markFeedsSeen(feedIds: string[]) {
  if (!feedIds.length) return;
  const changed = await useInboxStore.getState().markFeedsSeen(feedIds);
  if (changed === null) return;
  toast('已标记为已看', changed.length
    ? { action: { label: UNDO, onClick: () => void useInboxStore.getState().setItemsStatus(changed, 'unseen') } }
    : undefined);
}

/** 这些消息里没看过的标成已看；撤销把这次改的恢复成 unseen。 */
export async function markItemsSeen(itemIds: string[]) {
  const changed = [...itemSnapshot(itemIds)].filter(([, status]) => status === 'unseen').map(([id]) => id);
  if (changed.length && !(await useInboxStore.getState().setItemsStatus(changed, 'seen'))) return;
  toast('已标记为已看', changed.length
    ? { action: { label: UNDO, onClick: () => void useInboxStore.getState().setItemsStatus(changed, 'unseen') } }
    : undefined);
}

/**
 * 删除消息 = 置 ignored：所有列表都不再出现，重拉也回不来（按 guid 去重）。撤销恢复各条删除前的状态。
 * 返回是否删成了（正文页删完要回列表）。
 */
export async function deleteItems(itemIds: string[]): Promise<boolean> {
  const before = itemSnapshot(itemIds);
  const ids = [...before.keys()];
  if (!ids.length) return false;
  if (!(await useInboxStore.getState().setItemsStatus(ids, 'ignored'))) return false;
  toast(`已删除 ${ids.length} 条，不会再出现在订阅里`, {
    action: {
      label: UNDO,
      onClick: () => void (async () => {
        for (const [status, group] of groupByValue(before)) await useInboxStore.getState().setItemsStatus(group, status);
      })(),
    },
  });
  return true;
}
