import { StickyNote } from 'lucide-react';
import type { AppManifest } from '../types';
import { NotesEmbed } from './NotesEmbed';
import { NotesPanel } from './NotesPanel';
import { NotesThumb } from './NotesThumb';
import { NOTES_APP_ID } from './data';

export { NOTES_APP_ID };

export const NOTES_APP: AppManifest = {
  id: NOTES_APP_ID,
  // i18n-exception: 应用名中英两份都在说明书里，助手和模块库按语言取
  name: { zh: '便签', en: 'Notes' },
  description: {
    // i18n-exception: 给助手看的「什么时候该用我」
    zh: '记下零散的想法、待办和备忘，按页面归类。用户说「记一下」「备忘」「记到便签里」时用。',
    en: 'Jot down loose thoughts, to-dos and reminders, filed by page. Use it when the user says "note this", "remind me" or "add to notes".',
  },
  // i18n-exception: 搜索别名
  keywords: ['便签', '笔记', '备忘', '待办', 'bq', 'notes', 'memo', 'todo'],
  icon: StickyNote,
  perPage: 1,
  createsProject: false,
  Embed: NotesEmbed,
  Panel: NotesPanel,
  Thumb: NotesThumb,
};
