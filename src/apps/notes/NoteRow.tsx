import { Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { AppRecord } from '@/services/apps/appData';
import { deleteAppRecord } from '@/services/apps/appData';
import { noteOf } from './data';

/** 一条便签：助手写的前面带一个小星标；悬停出删除 */
export function NoteRow({ record, editable = true }: { record: AppRecord; editable?: boolean }) {
  const { t } = useTranslation('editor');
  const note = noteOf(record);
  return (
    <div className="group/note flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
      <span className="mt-1.5 flex size-3 shrink-0 items-center justify-center">
        {note.byAI
          ? <Sparkles className="size-3 text-fg-4" aria-label={t('apps.notes.byAI')} />
          : <span className="size-1 rounded-full bg-fg-4" />}
      </span>
      <p className="min-w-0 flex-1 whitespace-pre-wrap text-ui leading-prose text-foreground">{note.text}</p>
      {editable && (
        <Button variant="ghost" size="icon-xs" aria-label={t('apps.notes.delete')} title={t('apps.notes.delete')}
          className="text-muted-foreground opacity-0 group-hover/note:opacity-100 focus-visible:opacity-100"
          onClick={() => void deleteAppRecord(record.appId, record.id)}><X className="size-3" /></Button>
      )}
    </div>
  );
}
