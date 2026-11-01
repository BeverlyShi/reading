/**
 * appData — 内置应用（便签等）数据的命令薄封装。数据存在库里（app_projects / app_records），读写都在主进程
 * （见 packages/core/src/apps/records.ts）；页面里的 `reading-app` 块只是视窗。
 *
 * 同一个应用可能在几处同时开着视窗（同一页嵌了两次、两个标签页），任何一处改了数据，其余视窗要跟着刷新：
 * 这里带一个界面内的小通知，改数据的封装成功后都会广播 emitAppDataChanged(appId)。
 */

import type { AppProject, AppRecord } from '@reading/core/apps/records';
import { invoke } from '@/platform';

export type { AppProject, AppRecord };

export interface ListAppRecordsOptions {
  appId: string;
  /** 不传 = 所有页；null = 只要不属于任何页的；字符串 = 只要这一页（wiki 相对路径）的 */
  page?: string | null;
  /** 同 page 的三种口径 */
  projectId?: string | null;
}

// ── 变更通知 ────────────────────────────────────────────────────────────────

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();

/** 订阅某个应用的数据变更，返回取消订阅 */
export function onAppDataChanged(appId: string, cb: Listener): () => void {
  let set = listeners.get(appId);
  if (!set) {
    set = new Set();
    listeners.set(appId, set);
  }
  set.add(cb);
  return () => {
    set.delete(cb);
    if (set.size === 0 && listeners.get(appId) === set) listeners.delete(appId);
  };
}

/** 广播某个应用的数据变了；回调抛错不影响其余订阅者 */
export function emitAppDataChanged(appId: string): void {
  for (const cb of [...(listeners.get(appId) ?? [])]) {
    try {
      cb();
    } catch (e) {
      console.error('[appData] change listener failed', e);
    }
  }
}

/** 所有应用都广播一遍（页面改名这种不分应用的变更用） */
function emitAll(): void {
  for (const appId of [...listeners.keys()]) emitAppDataChanged(appId);
}

// ── 记录 ────────────────────────────────────────────────────────────────────

/** 新的在前 */
export async function listAppRecords(options: ListAppRecordsOptions): Promise<AppRecord[]> {
  return await invoke<AppRecord[]>('app_records_list', { input: options });
}

export async function createAppRecord(input: {
  appId: string;
  page?: string | null;
  projectId?: string | null;
  data: Record<string, unknown>;
}): Promise<AppRecord> {
  const record = await invoke<AppRecord>('app_record_create', { input });
  emitAppDataChanged(record.appId);
  return record;
}

/** 整个替换 data */
export async function updateAppRecord(id: string, data: Record<string, unknown>): Promise<AppRecord> {
  const record = await invoke<AppRecord>('app_record_update', { input: { id, data } });
  emitAppDataChanged(record.appId);
  return record;
}

export async function deleteAppRecord(appId: string, id: string): Promise<void> {
  await invoke('app_record_delete', { id });
  emitAppDataChanged(appId);
}

/** 页面改名 / 挪位置后，属于旧路径的记录与项目跟到新路径（所有应用一起）；返回挪了几条记录 */
export async function moveAppRecordsPage(from: string, to: string): Promise<number> {
  const moved = await invoke<number>('app_records_move_page', { input: { from, to } });
  emitAll();
  return moved;
}

// ── 项目 ────────────────────────────────────────────────────────────────────

/** 先建的在前 */
export async function listAppProjects(appId: string): Promise<AppProject[]> {
  return await invoke<AppProject[]>('app_projects_list', { appId });
}

export async function createAppProject(input: { appId: string; name: string; page?: string | null }): Promise<AppProject> {
  const project = await invoke<AppProject>('app_project_create', { input });
  emitAppDataChanged(project.appId);
  return project;
}

export async function renameAppProject(id: string, name: string): Promise<AppProject> {
  const project = await invoke<AppProject>('app_project_rename', { input: { id, name } });
  emitAppDataChanged(project.appId);
  return project;
}

/** 连带删掉项目下的记录 */
export async function deleteAppProject(appId: string, id: string): Promise<void> {
  await invoke('app_project_delete', { id });
  emitAppDataChanged(appId);
}
