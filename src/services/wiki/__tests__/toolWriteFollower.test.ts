/**
 * 界面跟随助手经服务做的写入（任务 14b）：只认 agent / mcp / relay 的批次；挪动、删除只改界面自己记的 rel
 * （服务已经改好的那几样不重做），结构变了整树整索引刷新，只改正文就逐页刷，改过的页通知开着的编辑器，待办改了重读。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ChangeMessage } from '@reading/core/api';

const wiki = { root: '/w' as string | null, refreshTree: vi.fn(), noteExternalWrite: vi.fn() };
const index = { byRel: new Map<string, unknown>([['A/已有.md', {}]]) };
const refreshIndex = vi.fn();
const refreshWikiPageNow = vi.fn();
const rekeyRelState = vi.fn();
const relocateRemoved = vi.fn();
const reloadTodo = vi.fn();

vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => wiki } }));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index, refresh: refreshIndex }) },
  refreshWikiPageNow: (...a: unknown[]) => refreshWikiPageNow(...a),
}));
vi.mock('@/services/wiki/relocate', () => ({
  rekeyRelState: (...a: unknown[]) => rekeyRelState(...a),
  relocateRemoved: (...a: unknown[]) => relocateRemoved(...a),
}));
vi.mock('@/stores/todoStore', () => ({ useTodoStore: { getState: () => ({ reload: reloadTodo }) } }));

import { applyToolChanges, followToolWrites } from '../toolWriteFollower';

const meta = {} as never;

beforeEach(() => {
  vi.clearAllMocks();
  wiki.root = '/w';
});

describe('applyToolChanges', () => {
  it('只改了已有页的正文：逐页刷索引、通知编辑器，不整树刷新', async () => {
    await applyToolChanges([{ entity: 'page', op: 'upsert', key: 'A/已有.md', data: meta }] as Change[]);
    expect(refreshWikiPageNow).toHaveBeenCalledWith('/w', 'A/已有.md');
    expect(wiki.noteExternalWrite).toHaveBeenCalledWith('A/已有.md');
    expect(wiki.refreshTree).not.toHaveBeenCalled();
    expect(rekeyRelState).not.toHaveBeenCalled();
  });

  it('挪动与删除：界面自己记的 rel 换键 / 摘掉（服务做过的不重做），整树整索引刷新', async () => {
    await applyToolChanges([
      { entity: 'page', op: 'move', from: 'A/已有.md', key: 'B/已有.md', data: meta },
      { entity: 'entry', op: 'remove', key: 'A/旧文件夹' },
    ] as Change[]);
    expect(rekeyRelState).toHaveBeenCalledWith('/w', [{ from: 'A/已有.md', to: 'B/已有.md' }], { serviceApplied: true });
    expect(relocateRemoved).toHaveBeenCalledWith('/w', ['A/旧文件夹'], { serviceApplied: true, refresh: false });
    expect(wiki.refreshTree).toHaveBeenCalledTimes(1);
    expect(refreshIndex).toHaveBeenCalledTimes(1);
    expect(wiki.noteExternalWrite).toHaveBeenCalledWith('B/已有.md');
  });

  it('新页、待办：整树刷新，待办重读', async () => {
    await applyToolChanges([
      { entity: 'page', op: 'upsert', key: 'A/新页.md', data: meta },
      { entity: 'entry', op: 'upsert', key: '待办.md', data: meta },
    ] as Change[]);
    expect(wiki.refreshTree).toHaveBeenCalled();
    expect(reloadTodo).toHaveBeenCalled();
  });

  it('没有根：什么都不做', async () => {
    wiki.root = null;
    await applyToolChanges([{ entity: 'page', op: 'upsert', key: 'A/已有.md', data: meta }] as Change[]);
    expect(refreshWikiPageNow).not.toHaveBeenCalled();
  });
});

describe('followToolWrites', () => {
  it('只跟 agent / mcp / relay 的 wiki 批次', async () => {
    let handler: (msg: ChangeMessage) => void = () => {};
    followToolWrites({ onChange: h => { handler = h; return () => {}; } });
    const batch = (origin: string, changes: Change[]) =>
      ({ type: 'changes', seq: 1, instance: 'i', origin, requestId: null, at: 0, changes }) as ChangeMessage;
    const page = { entity: 'page', op: 'upsert', key: 'A/已有.md', data: meta } as Change;
    handler(batch('ui', [page]));
    handler(batch('watcher', [page]));
    handler(batch('agent', [{ entity: 'setting', op: 'upsert', key: 'x', value: 1 } as Change]));
    await new Promise(r => setTimeout(r, 10));
    expect(refreshWikiPageNow).not.toHaveBeenCalled();
    handler(batch('relay', [page]));
    await vi.waitFor(() => expect(refreshWikiPageNow).toHaveBeenCalledWith('/w', 'A/已有.md'));
  });
});
