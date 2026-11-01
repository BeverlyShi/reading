/**
 * 助手调应用的 app 侧（appBridge）：在场情况、在右侧打开、便签四件工具（走 appData，开着的视窗收到变更通知）。
 * 库读写（invoke）打桩成内存表。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppRecord } from '@/services/apps/appData';
import { onAppDataChanged } from '@/services/apps/appData';
import { useAppDockStore } from '@/stores/appDockStore';
import { executeAppBridge } from '../appBridge';
import { registerPageApp } from '../scene';

const db = vi.hoisted(() => ({ records: [] as AppRecord[], seq: 0 }));

vi.mock('@/platform', () => ({
  invoke: vi.fn(async (cmd: string, payload: { input?: Record<string, unknown>; id?: string }) => {
    const input = payload.input ?? {};
    switch (cmd) {
      case 'app_records_list':
        return db.records
          .filter(r => r.appId === input.appId && (input.page === undefined || r.page === input.page))
          .slice()
          .reverse();
      case 'app_record_create': {
        db.seq += 1;
        const record: AppRecord = {
          id: `r${db.seq}`, appId: String(input.appId), projectId: null, page: (input.page ?? null) as string | null,
          data: input.data as Record<string, unknown>, createdAt: db.seq, updatedAt: db.seq,
        };
        db.records.push(record);
        return record;
      }
      case 'app_record_update': {
        const record = db.records.find(r => r.id === input.id)!;
        record.data = input.data as Record<string, unknown>;
        return record;
      }
      case 'app_record_delete':
        db.records = db.records.filter(r => r.id !== payload.id);
        return null;
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  }),
}));

const run = (tool: string, args: Record<string, unknown> = {}) =>
  executeAppBridge('app_tool', { app: 'notes', tool, args }) as Promise<Record<string, unknown>>;

beforeEach(() => {
  db.records = [];
  db.seq = 0;
  useAppDockStore.setState({ tabs: [], active: null, currentPage: 'topics/a.md' });
});

afterEach(() => {
  useAppDockStore.setState({ tabs: [], active: null, currentPage: null });
});

describe('在场情况与打开', () => {
  it('当前页面里放着的、右侧面板开着的；别的页面里的不算', async () => {
    const offA = registerPageApp('notes', 'topics/a.md');
    const offB = registerPageApp('notes', 'topics/b.md');
    expect(await executeAppBridge('app_scene', {})).toEqual({ currentPage: 'topics/a.md', page: ['notes'], dock: [] });
    useAppDockStore.setState({ currentPage: 'topics/c.md' });
    expect(await executeAppBridge('app_scene', {})).toEqual({ currentPage: 'topics/c.md', page: [], dock: [] });
    offA();
    offB();
  });

  it('open_app 在右侧打开；目录外的应用报错', async () => {
    expect(await executeAppBridge('open_app', { app: 'notes' })).toEqual({ ok: true });
    expect(useAppDockStore.getState()).toMatchObject({ tabs: ['notes'], active: 'notes' });
    expect(await executeAppBridge('app_scene', {})).toMatchObject({ dock: ['notes'] });
    await expect(executeAppBridge('open_app', { app: 'calendar' })).rejects.toThrow('calendar');
  });
});

describe('便签四件工具', () => {
  it('add 默认记到当前页、记成助手写的；none 不归页；视窗收到变更通知', async () => {
    const changed = vi.fn();
    const off = onAppDataChanged('notes', changed);
    expect(await run('notes_add', { text: '买牛奶' })).toEqual({ id: 'r1', text: '买牛奶', page: 'topics/a.md', by_ai: true });
    expect(await run('notes_add', { text: '随手一记', page: 'none' })).toMatchObject({ page: null });
    expect(changed).toHaveBeenCalledTimes(2);
    off();
  });

  it('list 默认只看当前页；all 看全部；没在看页面时列全部', async () => {
    await run('notes_add', { text: '甲' });
    await run('notes_add', { text: '乙', page: 'topics/b.md' });
    expect(((await run('notes_list')).notes as unknown[]).length).toBe(1);
    expect(((await run('notes_list', { page: 'all' })).notes as unknown[]).length).toBe(2);
    expect(((await run('notes_list', { page: 'topics/b.md' })).notes as { text: string }[])[0].text).toBe('乙');
    useAppDockStore.setState({ currentPage: null });
    expect(((await run('notes_list')).notes as unknown[]).length).toBe(2);
  });

  it('update 整条替换正文、谁写的不变；delete 删掉；找不到回 { error }', async () => {
    db.records.push({ id: 'u1', appId: 'notes', projectId: null, page: 'topics/a.md', data: { text: '用户写的' }, createdAt: 0, updatedAt: 0 });
    expect(await run('notes_update', { id: 'u1', text: '改过' })).toMatchObject({ text: '改过', by_ai: false });
    expect(await executeAppBridge('app_tool_label', { app: 'notes', tool: 'notes_delete', args: { id: 'u1' } })).toEqual({ label: '改过' });
    expect(await run('notes_delete', { id: 'u1' })).toEqual({ deleted: 'u1', text: '改过' });
    expect(db.records).toEqual([]);
    expect(await run('notes_delete', { id: 'u1' })).toHaveProperty('error');
    expect(await run('notes_add', { text: '  ' })).toHaveProperty('error');
  });

  it('删除前的短名字截到 40 字', async () => {
    await run('notes_add', { text: '字'.repeat(50) });
    expect(await executeAppBridge('app_tool_label', { app: 'notes', tool: 'notes_delete', args: { id: 'r1' } }))
      .toEqual({ label: `${'字'.repeat(40)}…` });
  });
});
