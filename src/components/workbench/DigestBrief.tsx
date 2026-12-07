/**
 * DigestBrief — 概览左栏的每日速递（概览 / 订阅改版：速递从订阅页挪进概览，照已验收原型的「报头」）。
 *
 * 一张卡片，上面是报头、下面是那一天的速递正文（DigestDocument，自己滚动、可编辑、带目录）：
 * - 报头第一行左边小字「每日速递」，右边 ‹ › 上一期 / 下一期（只在有速递的日子之间跳，到头置灰）、
 *   「往期 ⌄」小月历（DigestCalendar：有速递的日子可点，今天总能点）、「定时生成」引导的入口；
 * - 第二行用宋体写日期「10月22日 周四 · 今天」；一条细黑线收住。
 *
 * 默认停在今天；今天还没生成就停在最近一期。别处要开某一天（助手写完速递的卡片、点到 digests/<日期>.md）
 * 走 feedTabRequestStore.digest：App 先切到概览，这里消费掉请求换到那一天。
 * 停在哪一天报给 MCP 的 get_app_context（publishDigestDate）。
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlarmClock, ChevronLeft, ChevronRight } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { currentUiLanguage } from '@/i18n';
import { publishDigestDate } from '@/services/appContextService';
import { dateStart, listDigestDates, localDate, monthDayLabel } from '@/services/digest/digestFile';
import { getApi } from '@/services/api';
import { onEntityChanges } from '@/services/api/onChanges';
import { outputTopicRels } from '@/services/topics/topicStats';
import { buildNameIndex } from '@/services/wiki/pageView';
import { useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { useTopicTabRequestStore } from '@/stores/topicTabRequestStore';
import type { PeekOpenOptions } from '@/components/wiki/peekContext';
import { DigestCalendar } from '@/pages/InboxPage/DigestCalendar';
import { useWikiStructure } from '@/hooks/data';
import { useOpenedOnce } from '@/hooks/useOpenedOnce';

// 速递正文带编辑器（tiptap）与公式渲染，定时生成的引导弹窗也不小：都按需加载，概览的骨架先画出来
const DigestDocument = lazy(() => import('@/pages/InboxPage/DigestDocument').then(m => ({ default: m.DigestDocument })));
const DigestOnboardingDialog = lazy(() => import('@/pages/InboxPage/DigestOnboardingDialog').then(m => ({ default: m.DigestOnboardingDialog })));

/** 报头日期用的宋体（速递是内容不是界面，按设计规范的正文例外处理） */
const SERIF = 'font-serif';

/** 报头右上的小图标钮 */
const NAV_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30';

/** 「周四」/「Thu」 */
function weekdayLabel(date: string): string {
  const en = currentUiLanguage() === 'en';
  return new Intl.DateTimeFormat(en ? 'en' : 'zh-CN', { weekday: 'short' }).format(new Date(dateStart(date)));
}

export function DigestBrief({ root, onOpenPage, onShowItems }: {
  root: string;
  /** 正文里的 wiki 链接：App 级跳转 */
  onOpenPage: (rel: string) => void;
  /** 「在条目里看这一天」：去订阅页、带这一天的时间筛选 */
  onShowItems: (date: string) => void;
}) {
  const { t } = useTranslation('digest');
  const [dates, setDates] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  /** 用户选的那一天；null = 跟着默认走（今天，今天没有就最近一期） */
  const [picked, setPicked] = useState<string | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  // 引导弹窗第一次打开才加载、挂上，之后一直挂着（关闭动画照旧）
  const onboardingMounted = useOpenedOnce(onboardingOpen);

  const loadDates = useCallback(() => {
    listDigestDates(root).then(setDates).catch(() => setDates([])).finally(() => setLoaded(true));
  }, [root]);
  useEffect(() => {
    loadDates();
    const offChanges = onEntityChanges(getApi(), ['digest'], loadDates);
    window.addEventListener('focus', loadDates);
    return () => {
      offChanges();
      window.removeEventListener('focus', loadDates);
    };
  }, [loadDates]);

  const today = localDate();
  const date = picked ?? (dates.includes(today) || !dates.length ? today : dates[dates.length - 1]);

  // 别处要开某一天的速递：换到那一天
  const digestRequest = useFeedTabRequestStore(s => s.digest);
  useEffect(() => {
    if (!digestRequest) return;
    useFeedTabRequestStore.getState().clearDigest(digestRequest.seq);
    setPicked(digestRequest.date);
  }, [digestRequest]);

  // 报给 MCP 的 get_app_context：用户此刻在看哪一天的速递
  useEffect(() => {
    publishDigestDate(date);
    return () => publishDigestDate(null, date);
  }, [date]);

  const index = useWikiStructure();
  const names = useMemo(() => buildNameIndex(index), [index]);
  /** 速递正文里的链接：总结页落到它所在主题的工作区里开那篇，其余照常跳 */
  const openWikiTarget = useCallback((rel: string, _opts?: PeekOpenOptions) => {
    const page = index.byRel.get(rel);
    const topicRel = page?.type === 'output' ? outputTopicRels(page, index)[0] : undefined;
    if (topicRel) {
      useTopicTabRequestStore.getState().open(topicRel, rel);
      onOpenPage(topicRel);
    } else {
      onOpenPage(rel);
    }
  }, [index, onOpenPage]);

  // 上一期 / 下一期：只在有速递的日子之间跳（选着的那天没有速递时，按日期先后找最近的一期）
  const prev = [...dates].reverse().find(d => d < date) ?? null;
  const next = dates.find(d => d > date) ?? null;

  const isToday = date === today;
  const dateLine = `${monthDayLabel(date)} ${weekdayLabel(date)}${isToday ? ` · ${t('brief.today')}` : ''}`;

  return (
    <article aria-label={t('brief.title')} className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-background">
      <header className="shrink-0 px-7 pt-4">
        <div className="flex h-7 items-center justify-between gap-2">
          <span className="text-meta tracking-[0.12em] text-muted-foreground">{t('brief.title')}</span>
          <div className="flex items-center gap-0.5">
            <button type="button" className={NAV_BTN} aria-label={t('brief.prev')} title={t('brief.prev')} disabled={!prev} onClick={() => prev && setPicked(prev)}>
              <ChevronLeft className="size-3.5" />
            </button>
            <button type="button" className={NAV_BTN} aria-label={t('brief.next')} title={t('brief.next')} disabled={!next} onClick={() => next && setPicked(next)}>
              <ChevronRight className="size-3.5" />
            </button>
            <DigestCalendar label={t('brief.archive')} dates={dates} openDates={[]} activeDate={date} onPick={setPicked} />
            <button type="button" className={NAV_BTN} aria-label={t('brief.schedule')} title={t('brief.schedule')} onClick={() => setOnboardingOpen(true)}>
              <AlarmClock className="size-3" />
            </button>
          </div>
        </div>
        <div className={cn('mt-1.5 flex items-center justify-between gap-3 border-b border-foreground pb-3.5 text-sm text-fg-2', SERIF)}>
          <span data-testid="digest-date">{dateLine}</span>
        </div>
      </header>
      <div className="min-h-0 flex-1">
        {loaded && (
          <Suspense fallback={null}>
          <DigestDocument
            root={root}
            date={date}
            dates={dates}
            names={names}
            embedded
            onFocusIn={() => {}}
            onOpenPage={openWikiTarget}
            onPickDate={setPicked}
            onStart={() => setOnboardingOpen(true)}
            onShowItems={onShowItems}
          />
          </Suspense>
        )}
      </div>
      {onboardingMounted && (
        <Suspense fallback={null}>
          <DigestOnboardingDialog open={onboardingOpen} onOpenChange={setOnboardingOpen} />
        </Suspense>
      )}
    </article>
  );
}
