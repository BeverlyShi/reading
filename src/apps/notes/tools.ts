import { currentUiLanguage } from '@/i18n';
import { createAppRecord, deleteAppRecord, listAppRecords, updateAppRecord, type AppRecord } from '@/services/apps/appData';
import { useAppDockStore } from '@/stores/appDockStore';
import { NOTES_APP_ID, noteOf } from './data';

/**
 * 便签给助手的四件工具（工具说明在 core 的应用目录 apps/catalog.ts）。走 appData 的封装，开着的视窗跟着刷新。
 * 页面口径：current = 右侧面板记的当前页面；none = 不属于任何页；all = 所有页（只有列的时候）；其余当 wiki 相对路径。
 * 出错抛 Error，由 appBridge 包成 { error }。
 */

const LABEL_MAX = 40;

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function msg(zh: string, en: string): string {
  return currentUiLanguage() === 'en' ? en : zh;
}

function noteOut(record: AppRecord) {
  const note = noteOf(record);
  return { id: record.id, text: note.text, page: record.page, by_ai: note.byAI === true };
}

async function findNote(id: string): Promise<AppRecord> {
  const record = (await listAppRecords({ appId: NOTES_APP_ID })).find(item => item.id === id);
  // i18n-exception: 返回给助手的工具结果
  if (!record) throw new Error(msg(`没有 id 为「${id}」的便签，先用 notes_list 查`, `No note with id "${id}"; look it up with notes_list first`));
  return record;
}

function needText(args: Record<string, unknown>): string {
  const text = str(args.text);
  // i18n-exception: 返回给助手的工具结果
  if (!text) throw new Error(msg('text 不能为空', 'text must not be empty'));
  return text;
}

function needId(args: Record<string, unknown>): string {
  const id = str(args.id);
  // i18n-exception: 返回给助手的工具结果
  if (!id) throw new Error(msg('缺少 id', 'id is required'));
  return id;
}

export async function runNotesTool(tool: string, args: Record<string, unknown>): Promise<unknown> {
  const currentPage = useAppDockStore.getState().currentPage;
  switch (tool) {
    case 'notes_list': {
      const raw = str(args.page) || 'current';
      // 没在看页面时「当前页」无从谈起，列全部
      const page = raw === 'all' || (raw === 'current' && !currentPage) ? undefined : raw === 'current' ? currentPage : raw;
      const records = await listAppRecords({ appId: NOTES_APP_ID, page });
      return { page: page ?? 'all', notes: records.map(noteOut) };
    }
    case 'notes_add': {
      const text = needText(args);
      const raw = str(args.page) || 'current';
      const page = raw === 'none' ? null : raw === 'current' ? currentPage : raw;
      const record = await createAppRecord({ appId: NOTES_APP_ID, page, data: { text, byAI: true } });
      return noteOut(record);
    }
    case 'notes_update': {
      const id = needId(args);
      const text = needText(args);
      const before = noteOf(await findNote(id));
      // 谁写的不变：改了用户的便签，它仍是用户的
      const record = await updateAppRecord(id, { text, ...(before.byAI ? { byAI: true } : {}) });
      return noteOut(record);
    }
    case 'notes_delete': {
      const id = needId(args);
      const record = await findNote(id);
      await deleteAppRecord(NOTES_APP_ID, id);
      return { deleted: id, text: noteOf(record).text };
    }
    default:
      // i18n-exception: 返回给助手的工具结果
      throw new Error(msg(`便签没有工具「${tool}」`, `Notes has no tool "${tool}"`));
  }
}

/** 问用户之前给这次调用一个短名字：被操作的那条便签开头几个字 */
export async function describeNotesCall(_tool: string, args: Record<string, unknown>): Promise<string | null> {
  const id = str(args.id);
  if (!id) return null;
  const record = (await listAppRecords({ appId: NOTES_APP_ID })).find(item => item.id === id);
  if (!record) return null;
  const text = noteOf(record).text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > LABEL_MAX ? `${chars.slice(0, LABEL_MAX).join('')}…` : text;
}
