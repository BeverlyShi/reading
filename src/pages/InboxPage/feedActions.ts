/**
 * feedActions — 订阅源与消息的批量动作（订阅页表格化方案 §6–9；发现页表格化方案 §1–2）：表格行 ⋯、所在主题 chip、
 * 底部浮条、正文页、发现页共用。
 *
 * 每个动作都走 inboxStore 的乐观更新（失败时 store 已回滚并报错，这里就不再报成功），成功后弹 sonner toast，
 * 带「撤销」：移动主题（移回各自原来的主题）、新建主题并移入（移回 + 删掉这个新主题）、暂停 / 恢复（恢复各自原来的
 * enabled）、标记已看（把这次被改的条目恢复成 unseen）、删除消息（恢复各条删除前的状态）、
 * 取消订阅（撤销窗口内原样恢复，过了窗口才真删，见 inboxStore.unsubscribeFeeds）、
 * 从目录订阅（删掉刚订上的源；这次新建了主题的连主题一起删）。主题改名不带撤销（再改一次就是）。
 * 批量收录走收录那条路（CollectControls 的 collectItems）。
 */
import { toast } from 'sonner';
import i18n from '@/i18n';
import { UNSUBSCRIBE_UNDO_MS, useInboxStore } from '@/stores/inboxStore';
import { unfiledFolderName } from '@/services/feed/feedTable';
import type { DirectoryFeed } from '@/services/feed/directory';
import type { Feed, FeedItemStatus } from '@/services/feed/types';

const undoLabel = () => i18n.t('feeds:undo');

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
    ? unfiledFolderName()
    : useInboxStore.getState().folders.find(f => f.id === folderId)?.name ?? unfiledFolderName();
  toast(i18n.t('feeds:actions.moved', { name }), { action: { label: undoLabel(), onClick: () => void restoreFolders(before) } });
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
    toast.error(e instanceof Error ? i18n.t('feeds:actions.createFolderFailedWithReason', { reason: e.message }) : i18n.t('feeds:actions.createFolderFailed'));
    return;
  }
  if (!(await useInboxStore.getState().setFeedsFolder(feedIds, folderId))) {
    await useInboxStore.getState().deleteFolder(folderId).catch(() => {});
    return;
  }
  toast(i18n.t('feeds:actions.createdAndMoved', { name: folderName }), {
    action: {
      label: undoLabel(),
      onClick: () => void (async () => {
        await restoreFolders(before);
        await useInboxStore.getState().deleteFolder(folderId);
      })(),
    },
  });
}

/** 主题改名（主题选择器里的铅笔）：全局生效，侧栏同步变。落库失败报错。 */
export async function renameTopic(folderId: string, name: string) {
  try {
    await useInboxStore.getState().renameFolder(folderId, name);
  } catch (e) {
    toast.error(e instanceof Error ? i18n.t('feeds:actions.renameFailedWithReason', { reason: e.message }) : i18n.t('feeds:actions.renameFailed'));
  }
}

/**
 * 删除分类（主题选择器里的垃圾桶；侧栏不再挂分类后这是唯一的删除入口）：只拆分类，里面的源回「未分类」。
 * 撤销 = 按原名重建一个分类（排到最后）、把这些源移回去。
 */
export async function deleteTopic(folderId: string) {
  const store = useInboxStore.getState();
  const folder = store.folders.find(f => f.id === folderId);
  if (!folder) return;
  const members = store.feeds.filter(f => f.folderId === folderId).map(f => f.id);
  try {
    await store.deleteFolder(folderId);
  } catch (e) {
    toast.error(e instanceof Error ? i18n.t('feeds:actions.deleteFolderFailedWithReason', { reason: e.message }) : i18n.t('feeds:actions.deleteFolderFailed'));
    return;
  }
  toast(i18n.t('feeds:actions.folderDeleted', { name: folder.name }), {
    action: {
      label: undoLabel(),
      onClick: () => void (async () => {
        const again = await useInboxStore.getState().createFolder(folder.name);
        if (members.length) await useInboxStore.getState().setFeedsFolder(members, again.id);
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
  toast(enabled ? i18n.t('feeds:actions.resumed') : i18n.t('feeds:actions.paused'), {
    action: {
      label: undoLabel(),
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
  toast(i18n.t('feeds:actions.markedSeen'), changed.length
    ? { action: { label: undoLabel(), onClick: () => void useInboxStore.getState().setItemsStatus(changed, 'unseen') } }
    : undefined);
}

/** 这些消息里没看过的标成已看；撤销把这次改的恢复成 unseen。 */
export async function markItemsSeen(itemIds: string[]) {
  const changed = [...itemSnapshot(itemIds)].filter(([, status]) => status === 'unseen').map(([id]) => id);
  if (changed.length && !(await useInboxStore.getState().setItemsStatus(changed, 'seen'))) return;
  toast(i18n.t('feeds:actions.markedSeen'), changed.length
    ? { action: { label: undoLabel(), onClick: () => void useInboxStore.getState().setItemsStatus(changed, 'unseen') } }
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
  toast(i18n.t('feeds:actions.deleted', { count: ids.length }), {
    action: {
      label: undoLabel(),
      onClick: () => void (async () => {
        for (const [status, group] of groupByValue(before)) await useInboxStore.getState().setItemsStatus(group, status);
      })(),
    },
  });
  return true;
}

/** 取消订阅：立刻从界面上拿掉，撤销窗口（与 toast 同长）过了才真删，窗口内撤销原样恢复。 */
export function unsubscribeFeeds(feeds: Feed[]) {
  if (!feeds.length) return;
  const undo = useInboxStore.getState().unsubscribeFeeds(feeds.map(feed => feed.id));
  toast(feeds.length === 1 ? i18n.t('feeds:actions.unsubscribedOne', { title: feeds[0].title }) : i18n.t('feeds:actions.unsubscribedMany', { count: feeds.length }), {
    duration: UNSUBSCRIBE_UNDO_MS,
    action: { label: undoLabel(), onClick: undo },
  });
}

/** 「已订阅《X》，放在「主题」」：只新增了一个就报它的名字（目录里可能混着已订阅的，按新增的 id 找）。 */
function followedMessage(feedIds: string[], entries: DirectoryFeed[], folderName: string) {
  if (feedIds.length !== 1) return i18n.t('feeds:actions.followedMany', { count: feedIds.length, name: folderName });
  const title = useInboxStore.getState().feeds.find(f => f.id === feedIds[0])?.title ?? entries[0].title;
  return i18n.t('feeds:actions.followedOne', { title, name: folderName });
}

/** 订阅失败（登记之外的错，比如重读失败）：报错，返回 null。 */
async function follow(entries: DirectoryFeed[], folderId: string | null): Promise<string[] | null> {
  try {
    return await useInboxStore.getState().followDirectoryFeeds(entries, folderId);
  } catch (e) {
    toast.error(e instanceof Error ? i18n.t('feeds:actions.followFailedWithReason', { reason: e.message }) : i18n.t('feeds:actions.followFailed'));
    return null;
  }
}

/** 从目录订阅进某个主题（null = 未分类）；撤销 = 删掉这次新订上的源（刚订上，没有用户状态，直接删）。 */
export async function followToTopic(entries: DirectoryFeed[], folderId: string | null) {
  if (!entries.length) return;
  const added = await follow(entries, folderId);
  if (!added) return;
  if (!added.length) { toast(i18n.t('feeds:addSource.allSubscribed')); return; }
  const name = folderId === null
    ? unfiledFolderName()
    : useInboxStore.getState().folders.find(f => f.id === folderId)?.name ?? unfiledFolderName();
  toast(followedMessage(added, entries, name), {
    action: { label: undoLabel(), onClick: () => void useInboxStore.getState().deleteFeeds(added) },
  });
}

/** 新建主题（排在最后）并把目录里的这些源订进去；撤销 = 删掉新订上的源，再删掉这个新主题。 */
export async function createTopicAndFollow(entries: DirectoryFeed[], name: string) {
  if (!entries.length) return;
  let folderId: string;
  let folderName: string;
  try {
    const folder = await useInboxStore.getState().createFolder(name);
    folderId = folder.id;
    folderName = folder.name;
  } catch (e) {
    toast.error(e instanceof Error ? i18n.t('feeds:actions.createFolderFailedWithReason', { reason: e.message }) : i18n.t('feeds:actions.createFolderFailed'));
    return;
  }
  const added = await follow(entries, folderId);
  // 一个都没订上就别留下一个空主题
  if (!added?.length) {
    await useInboxStore.getState().deleteFolder(folderId).catch(() => {});
    if (added) toast(i18n.t('feeds:addSource.allSubscribed'));
    return;
  }
  toast(followedMessage(added, entries, folderName), {
    action: {
      label: undoLabel(),
      onClick: () => void (async () => {
        await useInboxStore.getState().deleteFeeds(added);
        await useInboxStore.getState().deleteFolder(folderId);
      })(),
    },
  });
}
