/**
 * DigestCalendar — 每日速递页头的日历图标：往期速递的入口（订阅侧栏重组 · 速递按日期开标签）。
 *
 * 点图标弹小日历：有速递的日子可点、没有的置灰（今天总能点），正在看的那天选中，已经开着标签的日子
 * 底下一个小点；日历下面「最近几期」列最近四期，常看的几天不用在月历里找。点哪一天都交给 onPick
 * （宽屏开成那一天的标签、已开就切过去；窄屏原地换这一天）。
 */

import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { enUS, zhCN } from 'react-day-picker/locale';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { currentUiLanguage } from '@/i18n';
import { dateStart, localDate, monthDayLabel } from '@/services/digest/digestFile';

/** 页头报上来的那一份：速递工作区知道有哪些日子、开着哪些，页头只管画图标 */
export interface DigestCalendarState {
  /** 给了就画成「文字 ⌄」的按钮（概览报头里的「往期」），否则是仅图标的日历钮 */
  label?: string;
  /** 有速递的日期，旧 → 新 */
  dates: string[];
  /** 开着标签的日期 */
  openDates: string[];
  /** 当前看的那一天（停在速递目录或原文标签上为 null） */
  activeDate: string | null;
  onPick: (date: string) => void;
}

const RECENT = 4;

/**
 * memo：日历（ui/calendar 的内部零件是内联组件）每重绘一次就整片重建，按下与松开之间重建了就点不中日子；
 * 页头别的状态变化不该连带它重绘。
 */
export const DigestCalendar = memo(function DigestCalendar({ label, dates, openDates, activeDate, onPick }: DigestCalendarState) {
  const { t } = useTranslation('digest');
  const [open, setOpen] = useState(false);
  const today = localDate();
  const has = new Set(dates);
  const opened = new Set(openDates);
  const shown = activeDate ?? dates[dates.length - 1] ?? today;
  const recent = dates.slice(-RECENT).reverse();
  const pick = (date: string) => {
    setOpen(false);
    onPick(date);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {label ? (
        <PopoverTrigger
          title={t('calendar.open')}
          className="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted aria-expanded:text-foreground"
        >
          {label}<ChevronDown className="size-2.5" />
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          title={t('calendar.open')}
          aria-label={t('calendar.open')}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted aria-expanded:text-foreground"
        >
          <CalendarDays className="size-3" />
        </PopoverTrigger>
      )}
      <PopoverContent align="end" className="w-auto rounded-lg border border-border bg-background p-1 shadow-none backdrop-blur-none">
        <Calendar
          mode="single"
          aria-label={t('calendar.pick')}
          locale={currentUiLanguage() === 'en' ? enUS : zhCN}
          weekStartsOn={1}
          selected={activeDate ? new Date(dateStart(activeDate)) : undefined}
          defaultMonth={new Date(dateStart(shown))}
          endMonth={new Date(dateStart(today))}
          disabled={day => {
            const d = localDate(day.getTime());
            return d > today || (d !== today && !has.has(d));
          }}
          modifiers={{ opened: day => opened.has(localDate(day.getTime())) && localDate(day.getTime()) !== activeDate }}
          modifiersClassNames={{
            opened: "relative after:pointer-events-none after:absolute after:bottom-[3px] after:left-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full after:bg-current after:opacity-50 after:content-['']",
          }}
          onSelect={day => { if (day) pick(localDate(day.getTime())); }}
        />
        <p className="max-w-[244px] px-2 pb-1.5 text-[11px] leading-normal text-muted-foreground/80">{t('calendar.hint')}</p>
        {recent.length > 0 && (
          <div className="mx-1 mt-0.5 border-t border-border pt-1.5 pb-0.5">
            <div className="px-1.5 pb-1 text-[11px] text-muted-foreground">{t('calendar.recent')}</div>
            {recent.map(date => {
              const notes = [date === today ? t('calendar.today') : '', opened.has(date) ? t('calendar.opened') : ''].filter(Boolean);
              return (
                <button
                  key={date}
                  type="button"
                  onClick={() => pick(date)}
                  className="flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-left text-xs hover:bg-muted"
                >
                  <span className="flex-1">{t('tab', { date: monthDayLabel(date) })}</span>
                  {notes.length > 0 && <span className="text-[11px] text-muted-foreground">{notes.join(' · ')}</span>}
                </button>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
});
