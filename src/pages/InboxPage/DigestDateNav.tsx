/**
 * DigestDateNav — 订阅「动态」首标签里的日期切换（信息速递 · 批 2，PRD §3.2）。
 *
 * 「‹ 10月9日 信息速递 ›」：‹ › 前一天 / 后一天（后一天超过今天就置灰）；点中间的日期弹小日历，
 * 有速递的日子可点、没有的置灰（今天总能点），当前日高亮，日历下一行淡色说明。换日期只换这一个标签的内容。
 * 整块嵌在标签里：按钮的 mousedown 照常冒泡给标签（按下即切到这个标签），点击只在这里处理。
 */

import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { enUS, zhCN } from 'react-day-picker/locale';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { currentUiLanguage } from '@/i18n';
import { cn } from '@/lib/utils';
import { dateStart, localDate, monthDayLabel, shiftDate } from '@/services/digest/digestFile';

const ARROW = 'flex size-5 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-border hover:text-foreground disabled:text-muted-foreground/30 disabled:hover:bg-transparent';

/**
 * memo：日历（ui/calendar 的内部零件是内联组件）每重绘一次就整片重建，按下与松开之间重建了就点不中日子；
 * 标签区别的状态变化不该连带它重绘，只在日期、可选日期、是否当前标签变了时才画。
 */
export const DigestDateNav = memo(function DigestDateNav({ date, dates, active, onChange }: {
  date: string;
  /** 有速递的日期 */
  dates: string[];
  /** 标签是当前标签：标题加粗 */
  active: boolean;
  onChange: (date: string) => void;
}) {
  const { t } = useTranslation('digest');
  const [open, setOpen] = useState(false);
  const today = localDate();
  const has = new Set(dates);
  const earliest = dates[0] ?? today;

  return (
    <span className="flex min-w-0 flex-1 items-center gap-0.5">
      <button
        type="button"
        aria-label={t('dateNav.prevDay')}
        title={t('dateNav.prevDay')}
        disabled={date <= earliest}
        onClick={e => { e.stopPropagation(); onChange(shiftDate(date, -1)); }}
        className={ARROW}
      >
        <ChevronLeft className="size-3" />
      </button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={t('dateNav.pickDate')}
          className={cn('min-w-0 truncate rounded-[4px] px-1 text-xs hover:bg-border/60', active && 'font-semibold')}
        >
          {t('dateNav.title', { date: monthDayLabel(date) })}
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto rounded-lg border border-border bg-background p-1 shadow-none backdrop-blur-none">
          <Calendar
            mode="single"
            locale={currentUiLanguage() === 'en' ? enUS : zhCN}
            weekStartsOn={1}
            selected={new Date(dateStart(date))}
            defaultMonth={new Date(dateStart(date))}
            endMonth={new Date(dateStart(today))}
            disabled={day => {
              const d = localDate(day.getTime());
              return d > today || (d !== today && !has.has(d));
            }}
            onSelect={day => {
              if (!day) return;
              setOpen(false);
              onChange(localDate(day.getTime()));
            }}
          />
          <p className="px-2 pb-1.5 text-[11px] text-muted-foreground/80">{t('dateNav.grayHint')}</p>
        </PopoverContent>
      </Popover>
      <button
        type="button"
        aria-label={t('dateNav.nextDay')}
        title={t('dateNav.nextDay')}
        disabled={date >= today}
        onClick={e => { e.stopPropagation(); onChange(shiftDate(date, 1)); }}
        className={ARROW}
      >
        <ChevronRight className="size-3" />
      </button>
    </span>
  );
});
