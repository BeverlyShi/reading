import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { AppRecord } from '@/services/apps/appData';
import { pageTitleOf } from '../registry';
import type { AppPanelProps } from '../types';
import { useAppRecords } from '../useAppRecords';
import { NOTES_APP_ID } from './data';
import { NoteInput } from './NoteInput';
import { NoteRow } from './NoteRow';

/**
 * 右侧的便签：全部便签按页面分组。正在看的那一页排第一组，其余按最近记过的排，
 * 没关联页面的放最后。「新便签」记到正在看的那一页（不在页面里就不关联页面）。
 */
export function NotesPanel({ currentPage }: AppPanelProps) {
  const { t } = useTranslation('editor');
  const { records } = useAppRecords(NOTES_APP_ID);
  const [adding, setAdding] = useState(false);

  const groups = useMemo(() => {
    const byPage = new Map<string | null, AppRecord[]>();
    for (const record of records) {
      const list = byPage.get(record.page) ?? [];
      list.push(record);
      byPage.set(record.page, list);
    }
    const pages = [...byPage.keys()].filter((page): page is string => page !== null && page !== currentPage);
    return [
      ...(currentPage ? [{ page: currentPage as string | null, records: byPage.get(currentPage) ?? [] }] : []),
      ...pages.map(page => ({ page: page as string | null, records: byPage.get(page)! })),
      ...(byPage.has(null) ? [{ page: null, records: byPage.get(null)! }] : []),
    ];
  }, [records, currentPage]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-3 pb-2">
        {adding
          ? <NoteInput page={currentPage} onDone={() => setAdding(false)} />
          : <Button size="sm" onClick={() => setAdding(true)}><Plus className="size-3" />{t('apps.notes.new')}</Button>}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pb-4">
        {groups.map(group => (
          <section key={group.page ?? ''} className="flex flex-col gap-0.5">
            <h3 className="px-2 pb-0.5 text-meta text-fg-4">
              {group.page ? pageTitleOf(group.page) : t('apps.notes.noPage')}
            </h3>
            {group.records.map(record => <NoteRow key={record.id} record={record} />)}
          </section>
        ))}
      </div>
    </div>
  );
}
