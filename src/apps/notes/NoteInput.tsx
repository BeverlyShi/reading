import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createAppRecord } from '@/services/apps/appData';
import { NOTES_APP_ID } from './data';

/** 新便签输入框：回车记下，Esc 取消，Shift+回车换行 */
export function NoteInput({ page, onDone }: { page: string | null; onDone: () => void }) {
  const { t } = useTranslation('editor');
  const [text, setText] = useState('');
  const submit = () => {
    const value = text.trim();
    if (!value) { onDone(); return; }
    void createAppRecord({ appId: NOTES_APP_ID, page, data: { text: value } }).then(() => { setText(''); onDone(); });
  };
  return (
    <textarea autoFocus rows={2} value={text} aria-label={t('apps.notes.new')}
      onChange={event => setText(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
        if (event.key === 'Escape') { event.preventDefault(); onDone(); }
      }}
      onBlur={submit}
      className="w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-ui leading-prose outline-none focus:border-ring" />
  );
}
