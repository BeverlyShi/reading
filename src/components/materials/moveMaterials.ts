/**
 * 资料列表里「所在主题」面板与批量「放进主题…」的写入：移到某个主题 / 移回未归类 / 新建主题并放入。
 *
 * 单一归属：一律走 moveBooksToTopic（从原主题摘掉再放进目标）。都是可撤销的 toast；
 * 新建的那次撤销连新主题一起删（同地图抽屉「移到其他主题…」回车新建，不要求填简介）。
 */

import { toast } from 'sonner';
import { deleteFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, titleRuleMessage } from '@/services/topics/createTopic';
import { moveBooksToTopic, revertBooksTopics } from '@/services/topics/setBooksTopics';
import { removeFolderTopic } from '@/services/topics/deleteTopic';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { truncateTitle } from '@/components/topics/topicVisuals';
import i18n from '@/i18n';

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
      ? i18n.t(moved ? 'materials:move.movedFrom' : 'materials:move.moved', { title: truncateTitle(index.byRel.get(targetRel)?.title ?? targetRel, 12) })
      : i18n.t('materials:move.detached');
    toast(message, {
      action: {
        label: i18n.t('materials:move.undo'),
        onClick: () => { void revertBooksTopics(root, changes).catch(e => toast.error(errorText(e, i18n.t('materials:move.undoFailed')))); },
      },
    });
    return true;
  } catch (e) {
    toast.error(errorText(e, i18n.t('materials:move.failed')));
    return false;
  }
}

/** 新建主题并把资料放进去；同名主题已存在就直接放进它。成功返回 true */
export async function createTopicWithMaterials(root: string, topicTitle: string, bookIds: string[]): Promise<boolean> {
  const title = topicTitle.trim();
  if (!isValidTopicTitle(title)) {
    toast.error(titleRuleMessage());
    return false;
  }
  const existing = useWikiIndexStore.getState().index.byType.question.find(page => page.title === title);
  if (existing) return moveMaterials(root, bookIds, existing.rel);
  try {
    // 新布局：归属是文件所在的文件夹，不写页头 book_ids，下面 moveBooksToTopic 把原文挪进去
    const folder = isWikiLayoutV2(root);
    const rel = await createTopicFile(root, title, '未解答', folder ? [] : bookIds); // i18n-exception: 页头 status 的落盘值
    // 单一归属：资料从原来的主题摘掉（新主题里已经写好，不再动它）
    const moved = await moveBooksToTopic(root, bookIds, rel);
    await refreshAll();
    toast(i18n.t('materials:move.created', { title: truncateTitle(title, 12) }), {
      action: {
        label: i18n.t('materials:move.undo'),
        onClick: () => {
          void (async () => {
            try {
              // 先把原文挪回去再删主题：新布局删的是整个主题文件夹
              if (moved.length > 0) await revertBooksTopics(root, moved);
              if (folder) await removeFolderTopic(root, useWikiIndexStore.getState().index, rel);
              else await deleteFile(root, rel);
              useTopicPinsStore.getState().removeRel(root, rel);
              await refreshAll();
            } catch (e) {
              toast.error(errorText(e, i18n.t('materials:move.undoFailedManual')));
            }
          })();
        },
      },
    });
    return true;
  } catch (e) {
    toast.error(errorText(e, i18n.t('materials:move.createFailed')));
    return false;
  }
}
