/**
 * WorkbenchHomePage — 概览（侧栏一级项；概览 / 订阅改版照已验收原型 App.dc.html 的概览页）。
 *
 * 页头只有「概览」（共用 Breadcrumb，即本页 h1），右侧「主题介绍」打开 wiki 根 主题介绍.md 的编辑框。
 * 下面两栏：左边是每日速递（DigestBrief：报头 + 那一天的速递，卡片里自己滚动），右边一列窄栏依次是
 * 待整理提醒（固定主题「待整理」里有资料才出现）、待办、最近。宽屏两栏各自滚动；窄了上下堆叠，整页滚动。
 *
 * 启动默认停在这一屏，所以 wiki 根要在这里读（useWikiTree：挂载时 loadRoot，聚焦时重列树），
 * 否则待办、随主题自动完成都要等进一次主题首页才有数据；索引跟着根由 useWikiIndex 重建。
 */

import { useState } from 'react';
import { BookText, ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { TRIAGE_TOPIC_REL } from '@/services/topics/triageTopic';
import type { RecentEntry } from '@/services/recent/recentStore';
import { Breadcrumb } from '@/components/Breadcrumb';
import { useWikiTree } from '@/components/wiki/WikiTabShared';
import { DigestBrief } from '@/components/workbench/DigestBrief';
import { RecentSection } from '@/components/workbench/RecentSection';
import { TodoSection } from '@/components/workbench/TodoSection';
import { TopicIntroDialog } from '@/components/workbench/TopicIntroDialog';
import { Button } from '@/components/ui/button';

export function WorkbenchHomePage({ onOpenPage, onOpenBook, onOpenTopic, onShowFeedDay }: {
  /** 打开一页 wiki（输出文档也给 rel，App 按 rel 分发） */
  onOpenPage: (rel: string) => void;
  /** 进整屏阅读 */
  onOpenBook: (bookId: string) => void;
  /** 待办上的主题标签、待整理提醒：进主题页，返回回到这一屏 */
  onOpenTopic: (rel: string) => void;
  /** 速递末尾「在条目里看这一天」：去订阅页、带这一天的时间筛选 */
  onShowFeedDay: (date: string) => void;
}) {
  const { t } = useTranslation('workbench');
  const { root } = useWikiTree();
  /** 页头右侧「主题介绍」：编辑 wiki 根的 主题介绍.md */
  const [introOpen, setIntroOpen] = useState(false);
  useWikiIndex();
  const triageCount = useWikiIndexStore(s => s.index.byRel.get(TRIAGE_TOPIC_REL)?.bookIds?.length ?? 0);

  const openRecent = (entry: RecentEntry) => {
    if (entry.kind === 'reader') onOpenBook(entry.key);
    else onOpenPage(entry.key);
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div data-tauri-drag-region="deep" className="h-1.5 shrink-0" />
      <div data-tauri-drag-region="deep" className="flex min-h-9 shrink-0 items-center justify-between px-6">
        <Breadcrumb items={[{ label: t('home.overview') }]} />
        {root && (
          <Button variant="ghost" className="h-7 gap-1.5 px-2 text-xs text-foreground/70" onClick={() => setIntroOpen(true)}>
            <BookText className="size-3" />{t('topicIntro.title')}
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-6 pt-3 pb-6 lg:overflow-hidden">
        <div className="flex flex-col gap-6 lg:h-full lg:flex-row">
          <div className="flex h-[72vh] min-w-0 flex-col lg:h-full lg:flex-1">
            {root ? (
              <DigestBrief root={root} onOpenPage={onOpenPage} onShowItems={onShowFeedDay} />
            ) : (
              <div className="flex flex-1 items-center justify-center rounded-2xl border border-border px-7 py-14 text-center text-xs text-muted-foreground">
                {t('home.digestNeedsRoot')}
              </div>
            )}
          </div>

          <aside aria-label={t('home.rail')} className="flex min-w-0 flex-col gap-6 lg:w-[320px] lg:shrink-0 lg:overflow-y-auto">
            {triageCount > 0 && (
              <button
                type="button"
                onClick={() => onOpenTopic(TRIAGE_TOPIC_REL)}
                className="flex w-full items-center gap-2.5 rounded-xl border border-border bg-muted/50 px-3.5 py-3 text-left transition-colors hover:bg-muted"
              >
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-semibold">{t('home.unclassifiedTitle')}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">{t('home.unclassifiedHint')}</span>
                </span>
                <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
              </button>
            )}
            <div><TodoSection onOpenTopic={onOpenTopic} /></div>
            <div><RecentSection onOpen={openRecent} /></div>
          </aside>
        </div>
      </div>
      {root && <TopicIntroDialog root={root} open={introOpen} onOpenChange={setIntroOpen} />}
    </div>
  );
}
