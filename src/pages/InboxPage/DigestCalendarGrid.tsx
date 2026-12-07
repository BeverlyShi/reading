/**
 * 速递小月历的月历本体：日期选择器（react-day-picker 和它的语言包）按需加载，点开日历才取，不进首包。
 */

import { enUS, zhCN } from 'react-day-picker/locale';
import { Calendar } from '@/components/ui/calendar';
import { currentUiLanguage } from '@/i18n';
import { dateStart, localDate } from '@/services/digest/digestFile';

export function DigestCalendarGrid({ label, has, opened, activeDate, shown, today, onPick }: {
  label: string;
  has: Set<string>;
  opened: Set<string>;
  activeDate: string | null;
  shown: string;
  today: string;
  onPick: (date: string) => void;
}) {
  return (
    <Calendar
      mode="single"
      aria-label={label}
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
      onSelect={day => { if (day) onPick(localDate(day.getTime())); }}
    />
  );
}
