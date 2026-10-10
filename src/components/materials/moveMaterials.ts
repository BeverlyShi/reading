/**
 * 资料列表里「所在主题」面板与批量「放进主题…」的写入：移到某个主题 / 移回未归类 / 新建主题并放入。
 *
 * 单一归属：一律走 moveBooksToTopic（从原主题摘掉再放进目标）。都是可撤销的 toast；
 * 新建的那次撤销连新主题一起删（同地图抽屉「移到其他主题…」回车新建，不要求填简介）。
 */

import { toast } from 'sonner';
import { deleteFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, TITLE_RULE_MESSAGE } from '@/services/topics/createTopic';
import { moveBooksToTopic, revertBooksTopics } from '@/services/topics/setBooksTopics';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { truncateTitle } from '@/components/topics/topicVisuals';

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

async function refreshAll() {
  await useWikiStore.getState().refreshTree();
  await useWikiIndexStore.getState().refresh();
}

/** 移到 targetRel（null = 移出主题回未归类）。成功返回 true */
export async function moveMaterials(root: string, bookIds: string[], targetRel: string | null): Promise<boolean> {
  const index = useWikiIndexStore.getState().index;
  try {
    const changes = await moveBooksToTopic(root, bookIds, targetRel);
    if (changes.length === 0) return true;
    const moved = changes.some(change => change.rel !== targetRel && change.removed.length > 0);
    const message = targetRel
      ? `已放进「${truncateTitle(index.byRel.get(targetRel)?.title ?? targetRel, 12)}」${moved ? '，并从原主题移出' : ''}`
      : '已移出主题，资料回到了「未归类」';
    toast(message, {
      action: {
        label: '撤销',
        onClick: () => { void revertBooksTopics(root, changes).catch(e => toast.error(errorText(e, '撤销失败'))); },
      },
    });
    return true;
  } catch (e) {
    toast.error(errorText(e, '放进主题失败，请重试'));
    return false;
  }
}

/** 新建主题并把资料放进去；同名主题已存在就直接放进它。成功返回 true */
export async function createTopicWithMaterials(root: string, topicTitle: string, bookIds: string[]): Promise<boolean> {
  const title = topicTitle.trim();
  if (!isValidTopicTitle(title)) {
    toast.error(TITLE_RULE_MESSAGE);
    return false;
  }
  const existing = useWikiIndexStore.getState().index.byType.question.find(page => page.title === title);
  if (existing) return moveMaterials(root, bookIds, existing.rel);
  try {
    const rel = await createTopicFile(root, title, '未解答', bookIds);
    // 单一归属：资料从原来的主题摘掉（新主题里已经写好，不再动它）
    const moved = await moveBooksToTopic(root, bookIds, rel);
    await refreshAll();
    toast(`已新建主题「${truncateTitle(title, 12)}」并放入`, {
      action: {
        label: '撤销',
        onClick: () => {
          void (async () => {
            try {
              await deleteFile(root, rel);
              if (moved.length > 0) await revertBooksTopics(root, moved);
              useTopicPinsStore.getState().removeRel(root, rel);
              await refreshAll();
            } catch (e) {
              toast.error(errorText(e, '撤销失败，请手动删除'));
            }
          })();
        },
      },
    });
    return true;
  } catch (e) {
    toast.error(errorText(e, '新建主题失败，请重试'));
    return false;
  }
}
