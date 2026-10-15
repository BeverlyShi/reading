/**
 * DigestArchive — 速递目录：每日速递的标签全关掉时（停在藏起来的宿主标签上）内容区显示这一页，像浏览器的新标签页。
 *
 * 从上到下：标题与一句说明 → 最新一期一张卡（日期 · 今天 / 星期 · 几点生成，预览开头的今日总结段，点卡片开成标签）
 * → 往期一行一期（日期、星期、开头一句），按「本周 / 上周 / 更早」分组，「更早」默认折起。开着标签的标「已打开」。
 * 没生成速递的日子不列；找具体哪天用页头日历。预览文字由 digestLead 从文件里取（最多读最近 MAX_READ 期）。
 */

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DOC_H1 } from '@/components/wiki/DocCard';
import {
  DIGEST_WRITTEN_EVENT, digestLead, localDate, monthDayLabel, readDigest, shiftDate, weekdayLabel,
} from '@/services/digest/digestFile';

/** 最多读最近几期的正文做预览：再往前的只列日期 */
const MAX_READ = 60;

interface Preview {
  lead: string;
  generatedAt: number | null;
}

/** 本周一（周一起算） */
function mondayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const back = (new Date(y, m - 1, d).getDay() + 6) % 7;
  return shiftDate(date, -back);
}

function timeLabel(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function DigestArchive({ root, dates, openDates, onOpen }: {
  root: string;
  /** 有速递的日期，旧 → 新（至少一期；一期都没有时调用方显示开启引导） */
  dates: string[];
  /** 开着标签的日期 */
  openDates: string[];
  onOpen: (date: string) => void;
}) {
  const { t } = useTranslation('digest');
  const [previews, setPreviews] = useState<Map<string, Preview>>(new Map());
  const [earlier, setEarlier] = useState(false);
  const [reloadSeq, setReloadSeq] = useState(0);

  useEffect(() => {
    const bump = () => setReloadSeq(seq => seq + 1);
    window.addEventListener(DIGEST_WRITTEN_EVENT, bump);
    return () => window.removeEventListener(DIGEST_WRITTEN_EVENT, bump);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const wanted = dates.slice(-MAX_READ);
    void Promise.all(wanted.map(async date => [date, await readDigest(root, date)] as const)).then(results => {
      if (cancelled) return;
      setPreviews(new Map(results.map(([date, doc]) => [date, {
        lead: doc ? digestLead(doc.body) : '',
        generatedAt: doc?.meta.generatedAt ?? null,
      }])));
    });
    return () => { cancelled = true; };
  }, [root, dates, reloadSeq]);

  const today = localDate();
  const opened = new Set(openDates);
  const latest = dates[dates.length - 1];
  const groups = useMemo(() => {
    const thisWeek = mondayOf(today);
    const lastWeek = shiftDate(thisWeek, -7);
    const rest = dates.slice(0, -1).reverse();
    return [
      { key: 'thisWeek' as const, rows: rest.filter(date => date >= thisWeek) },
      { key: 'lastWeek' as const, rows: rest.filter(date => date >= lastWeek && date < thisWeek) },
      { key: 'earlier' as const, rows: rest.filter(date => date < lastWeek) },
    ].filter(group => group.rows.length > 0);
  }, [dates, today]);
  const hiddenEarlier = !earlier && groups.some(group => group.key === 'earlier');

  const latestPreview = previews.get(latest);
  const latestMeta = [
    latest === today ? `${t('archive.today')} ${weekdayLabel(latest)}` : weekdayLabel(latest),
    latestPreview?.generatedAt ? t('archive.generatedAt', { time: timeLabel(latestPreview.generatedAt) }) : '',
  ].filter(Boolean);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-[720px] px-8 pt-7 pb-20">
        <h1 className={DOC_H1}>{t('archive.title')}</h1>
        <p className="mb-6 text-xs text-muted-foreground">{t('archive.intro')}</p>

        <button
          type="button"
          onClick={() => onOpen(latest)}
          className="flex w-full flex-col gap-2.5 rounded-xl border border-border p-4 text-left transition-colors outline-hidden hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">{t('tab', { date: monthDayLabel(latest) })}</span>
            {latestMeta.map(part => <span key={part}>· {part}</span>)}
            {opened.has(latest) && <span>· {t('archive.opened')}</span>}
          </span>
          {latestPreview?.lead && (
            <span className="line-clamp-3 text-sm leading-relaxed text-foreground/85">{latestPreview.lead}</span>
          )}
          <span className="inline-flex h-7 items-center self-start rounded-md bg-primary px-3 text-xs text-primary-foreground">
            {t('archive.open')}
          </span>
        </button>

        {groups.filter(group => earlier || group.key !== 'earlier').map(group => (
          <section key={group.key} aria-label={t(`archive.${group.key}`)}>
            <h2 className="pt-6 pb-1 text-xs font-semibold text-muted-foreground">{t(`archive.${group.key}`)}</h2>
            {group.rows.map(date => (
              <button
                key={date}
                type="button"
                onClick={() => onOpen(date)}
                className="-mx-2.5 grid w-[calc(100%+20px)] grid-cols-[92px_minmax(0,1fr)_auto] items-baseline gap-3.5 rounded-lg px-2.5 py-2 text-left outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="text-[13px] whitespace-nowrap">
                  {monthDayLabel(date)}
                  <span className="ml-1.5 text-xs text-muted-foreground">{weekdayLabel(date)}</span>
                </span>
                <span className="truncate text-[13px] text-foreground/70">{previews.get(date)?.lead ?? ''}</span>
                <span className={cn('text-[11px] whitespace-nowrap text-muted-foreground', !opened.has(date) && 'invisible')}>
                  {t('archive.opened')}
                </span>
              </button>
            ))}
          </section>
        ))}

        {hiddenEarlier && (
          <button
            type="button"
            onClick={() => setEarlier(true)}
            className="mt-3 inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('archive.showEarlier')}<ChevronDown className="size-3" />
          </button>
        )}
      </div>
    </div>
  );
}
