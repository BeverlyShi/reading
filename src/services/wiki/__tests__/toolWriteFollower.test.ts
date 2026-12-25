/**
 * 界面跟随助手经服务做的写入（任务 14b）：只认 agent / mcp / relay 的批次；挪动、删除只改界面自己记的 rel
 * （服务已经改好的那几样不重做），结构变了刷文件树（索引是服务的镜像，自己跟上），改过的页通知开着的编辑器，待办改了重读。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ChangeMessage } from '@reading/core/api';

const wiki = { tree: [{ relPath: 'A/已有.md', isDir: false }], root: '/w' as string | null, refreshTree: vi.fn(), noteExternalWrite: vi.fn() };
const index = { byRel: new Map<string, unknown>([['A/已有.md', {}], ['A/新页.md', {}]]) };
const rekeyRelState = vi.fn();
const relocateRemoved = vi.fn();
const reloadTodo = vi.fn();

vi.mock('@/stores/wikiStore', () => ({ useWikiStore: { getState: () => wiki } }));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index }) },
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
  it('只改了已有页的正文：通知编辑器，不刷文件树', async () => {
    await applyToolChanges([{ entity: 'page', op: 'upsert', key: 'A/已有.md', data: meta }] as Change[]);
    expect(wiki.noteExternalWrite).toHaveBeenCalledWith('A/已有.md');
    expect(wiki.refreshTree).not.toHaveBeenCalled();
    expect(rekeyRelState).not.toHaveBeenCalled();
  });

  it('挪动与删除：界面自己记的 rel 换键 / 摘掉（服务做过的不重做），刷文件树', async () => {
    await applyToolChanges([
      { entity: 'page', op: 'move', from: 'A/已有.md', key: 'B/已有.md', data: meta },
      { entity: 'entry', op: 'remove', key: 'A/旧文件夹' },
    ] as Change[]);
    expect(rekeyRelState).toHaveBeenCalledWith('/w', [{ from: 'A/已有.md', to: 'B/已有.md' }], { serviceApplied: true });
    expect(relocateRemoved).toHaveBeenCalledWith('/w', ['A/旧文件夹'], { serviceApplied: true, refresh: false });
    expect(wiki.refreshTree).toHaveBeenCalledTimes(1);
    expect(wiki.noteExternalWrite).toHaveBeenCalledWith('B/已有.md');
  });

  it('助手只新建一页：索引已经更新但文件树还没有时，刷新一次目录', async () => {
    await applyToolChanges([{ entity: 'page', op: 'upsert', key: 'A/新页.md', data: meta }] as Change[]);
    expect(wiki.refreshTree).toHaveBeenCalledTimes(1);
    expect(wiki.noteExternalWrite).toHaveBeenCalledWith('A/新页.md');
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
    expect(wiki.noteExternalWrite).not.toHaveBeenCalled();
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
    expect(wiki.noteExternalWrite).not.toHaveBeenCalled();
    handler(batch('relay', [page]));
    await vi.waitFor(() => expect(wiki.noteExternalWrite).toHaveBeenCalledWith('A/已有.md'));
  });
});
