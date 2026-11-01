import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { AppEmbedProps } from '../types';
import { useAppRecords } from '../useAppRecords';
import { NOTES_APP_ID } from './data';
import { NoteInput } from './NoteInput';
import { NoteRow } from './NoteRow';

/** 页面里的便签：只显示记在这一页的；「添加」记一条到这一页 */
export function NotesEmbed({ page, editable }: AppEmbedProps) {
  const { t } = useTranslation('editor');
  const { records } = useAppRecords(NOTES_APP_ID, { page });
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-0.5">
      {records.map(record => <NoteRow key={record.id} record={record} editable={editable} />)}
      {editable && (adding
        ? <div className="px-1 pt-1"><NoteInput page={page} onDone={() => setAdding(false)} /></div>
        : (
          <div className="pt-1">
            <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setAdding(true)}>
              <Plus className="size-3" />{t('apps.notes.add')}
            </Button>
          </div>
        ))}
    </div>
  );
}
