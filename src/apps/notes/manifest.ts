import { StickyNote } from 'lucide-react';
import { appCatalogEntry } from '@reading/core/apps/catalog';
import type { AppManifest } from '../types';
import { NotesEmbed } from './NotesEmbed';
import { NotesPanel } from './NotesPanel';
import { NotesThumb } from './NotesThumb';
import { NOTES_APP_ID } from './data';

export { NOTES_APP_ID };

// 名字、说明、搜索别名在 core 的应用目录里（助手也读它），这里只接界面那几样
const catalog = appCatalogEntry(NOTES_APP_ID)!;

export const NOTES_APP: AppManifest = {
  id: NOTES_APP_ID,
  name: catalog.name,
  description: catalog.description,
  keywords: catalog.keywords,
  icon: StickyNote,
  perPage: 1,
  createsProject: false,
  Embed: NotesEmbed,
  Panel: NotesPanel,
  Thumb: NotesThumb,
};
