/**
 * useSaveExcerpt — 阅读器里「摘录」这个动作的统一入口（阅读器摘录 · 批 2）
 *
 * 三处选区工具栏（整屏 / 主题标签内嵌阅读、收件箱、转写稿）共用它：把选中的原文（有译文就
 * 连译文一起）追加到这份资料的摘录页，成功后刷新文件树与索引，让资料栏、资料页、阅读器侧栏
 * 立刻看得见。老的 translations 表不再写入。
 *
 * 追加前先确认索引是这个 wiki 根建出来的——索引没建过就找不到已有的摘录页，会白建第二页。
 * 页面正开在某个标签里时，追加完通知它重读磁盘（见 wikiStore 的 noteExternalWrite）。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { appendExcerpt } from '@/services/wiki/excerpts';
import type { HighlightColor } from '@/services/wiki/highlights';
import { treeFileTitles } from '@/services/topics/createKnowledge';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

export interface SaveExcerptInput {
  bookId: string;
  bookTitle: string;
  /** 选中的原文 */
  text: string;
  /** 译文；只有在翻译气泡里点「存为摘录」才有 */
  translation?: string;
  /** 阅读器的 cfiRange 原样；空 = 这一条不带位置（转写稿） */
  position?: string;
  /** 阅读页高亮的颜色与笔记（见 services/wiki/highlights） */
  color?: HighlightColor;
  note?: string;
  /** 事先定好的块 id（最后一段）：阅读页的高亮先画后存，id 要一开始就有 */
  blockId?: string;
}

export function useSaveExcerpt() {
  const { t } = useTranslation('reader');
  /** `quiet`：不弹「已加入摘录」——高亮当场就画在正文上，不用再说一遍 */
  return useCallback(async (input: SaveExcerptInput, opts?: { quiet?: boolean }): Promise<{ rel: string; blockId: string } | null> => {
    const root = useWikiStore.getState().root;
    if (!root) {
      toast.error(t('excerpt.noWikiRoot'));
      return null;
    }
    if (!input.text.trim()) return null;
    try {
      if (useWikiIndexStore.getState().indexedRoot !== root) await useWikiIndexStore.getState().refresh();
      const index = useWikiIndexStore.getState().index;
      const takenTitles = [
        ...[...index.byRel.values()].map(page => page.title),
        ...treeFileTitles(useWikiStore.getState().tree ?? []),
      ];
      const saved = await appendExcerpt(root, index, { ...input, takenTitles });
      useWikiStore.getState().noteExternalWrite(saved.rel);
      await useWikiStore.getState().refreshTree();
      await useWikiIndexStore.getState().refresh();
      if (!opts?.quiet) toast(t('excerpt.saved'));
      return saved;
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t('excerpt.failed'));
      return null;
    }
  }, [t]);
}
