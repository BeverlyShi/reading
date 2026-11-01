import type { AppRecord } from '@/services/apps/appData';

export const NOTES_APP_ID = 'notes';

/** 一条便签的数据：正文，以及是不是助手写的 */
export interface NoteData {
  text: string;
  byAI?: boolean;
}

export function noteOf(record: AppRecord): NoteData {
  const data = record.data as Partial<NoteData>;
  return { text: typeof data.text === 'string' ? data.text : '', byAI: data.byAI === true };
}
