/**
 * agentShellStore.test.ts — 全局 Agent 外壳状态（悬浮球 + 右侧浮层面板）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAgentShellStore, type AgentEnv } from '../agentShellStore';
import type { Citation } from '@/services/aiChatService';
import type { Book } from '@/types/book';

function book(id: string): Book {
  return { id, title: `书 ${id}`, format: 'epub', createdAt: 0 } as Book;
}

function citation(): Citation {
  return { no: 1, bookId: 'b-1', jumpCfi: 'epubcfi(/6/2)', highlightCfis: [], text: '' } as unknown as Citation;
}

function workspaceEnv(over: Partial<AgentEnv> = {}): AgentEnv {
  return {
    kind: 'workspace',
    book: book('b-1'),
    canvasScope: { kind: 'project', id: 'p-1' },
    researchScope: {
      topicName: '增长',
      projectId: 'p-1',
      books: [{ id: 'b-1', title: '书 b-1', author: '' }],
      focusBookId: 'b-1',
    },
    ...over,
  };
}

beforeEach(() => {
  useAgentShellStore.setState({
    open: false, pinned: false, runState: 'idle', env: null, pendingContext: null, citationJump: null,
  });
});

describe('agentShellStore', () => {
  it('开合面板：open / close / toggle', () => {
    const s = () => useAgentShellStore.getState();
    s().openPanel();
    expect(s().open).toBe(true);
    s().closePanel();
    expect(s().open).toBe(false);
    s().togglePanel();
    expect(s().open).toBe(true);
    s().togglePanel();
    expect(s().open).toBe(false);
  });

  it('固定开关：默认不固定，togglePin 来回切，且不影响开合', () => {
    const s = () => useAgentShellStore.getState();
    expect(s().pinned).toBe(false);
    s().openPanel();
    s().togglePin();
    expect(s().pinned).toBe(true);
    expect(s().open).toBe(true);
    s().closePanel();
    // 关面板不解除固定：下次打开仍是用户选定的固定态
    expect(s().pinned).toBe(true);
    s().togglePin();
    expect(s().pinned).toBe(false);
  });

  it('运行态三态流转；同值不产生新状态', () => {
    const s = () => useAgentShellStore.getState();
    s().setRunState('running');
    expect(s().runState).toBe('running');
    const before = s();
    s().setRunState('running');
    expect(useAgentShellStore.getState()).toBe(before);
    s().setRunState('done');
    expect(s().runState).toBe('done');
  });

  it('publishEnv 关键字段值相等则短路，不换对象引用（防面板抖动）', () => {
    const s = () => useAgentShellStore.getState();
    s().publishEnv(workspaceEnv());
    const first = s().env;
    // 新对象、同值（连 book 都是新实例）→ 不得替换
    s().publishEnv(workspaceEnv());
    expect(s().env).toBe(first);
    // onImport 这类回调引用不参与比对
    s().publishEnv(workspaceEnv({ onImport: () => {} }));
    expect(s().env).toBe(first);
  });

  it('publishEnv 关键字段变化时更新（换书 / 换镜头 / 换章节 / 换成员名单）', () => {
    const s = () => useAgentShellStore.getState();
    s().publishEnv(workspaceEnv());
    s().publishEnv(workspaceEnv({ book: book('b-2') }));
    expect(s().env?.book?.id).toBe('b-2');

    s().publishEnv({ kind: 'bookshelf' });
    expect(s().env?.kind).toBe('bookshelf');

    s().publishEnv({ kind: 'reader', book: book('b-1'), currentChapter: '第一章' });
    s().publishEnv({ kind: 'reader', book: book('b-1'), currentChapter: '第二章' });
    expect(s().env?.currentChapter).toBe('第二章');

    const twoBooks = workspaceEnv();
    twoBooks.researchScope!.books = [
      { id: 'b-1', title: '书 b-1', author: '' },
      { id: 'b-2', title: '书 b-2', author: '' },
    ];
    s().publishEnv(twoBooks);
    expect(s().env?.researchScope?.books).toHaveLength(2);
  });

  it('clearEnv 清空环境', () => {
    const s = () => useAgentShellStore.getState();
    s().publishEnv(workspaceEnv());
    s().clearEnv();
    expect(s().env).toBeNull();
  });

  it('pendingContext 取一次就没了（同一段划线能再送一次）', () => {
    const s = () => useAgentShellStore.getState();
    expect(s().consumePendingContext()).toBeNull();
    s().setPendingContext('这段话什么意思');
    expect(s().consumePendingContext()).toBe('这段话什么意思');
    expect(s().pendingContext).toBeNull();
    expect(s().consumePendingContext()).toBeNull();
  });

  it('registerCitationJump 返回注销函数，重复注销幂等', () => {
    const s = () => useAgentShellStore.getState();
    const fn = vi.fn();
    const unregister = s().registerCitationJump(fn);
    expect(s().citationJump).toBe(fn);

    s().citationJump?.(citation());
    expect(fn).toHaveBeenCalledTimes(1);

    unregister();
    expect(s().citationJump).toBeNull();
    unregister();
    expect(s().citationJump).toBeNull();
  });

  it('注销不得顶掉后来者（换页时新页面已先注册）', () => {
    const s = () => useAgentShellStore.getState();
    const older = vi.fn();
    const newer = vi.fn();
    const unregisterOlder = s().registerCitationJump(older);
    s().registerCitationJump(newer);
    unregisterOlder();
    expect(s().citationJump).toBe(newer);
  });
});
