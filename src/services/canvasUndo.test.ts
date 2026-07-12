import { describe, it, expect } from 'vitest';
import { CanvasUndoManager, type CanvasUndoEntry } from './canvasUndo';

describe('CanvasUndoManager', () => {
  it('push / undo / redo 顺序语义', async () => {
    const manager = new CanvasUndoManager();
    let state = 'A';

    const entry: CanvasUndoEntry = {
      id: '1',
      label: '改名为 B',
      source: 'user',
      undo: async () => { state = 'A'; },
      redo: async () => { state = 'B'; },
    };

    manager.push(entry);
    expect(manager.canUndo()).toBe(true);
    expect(manager.canRedo()).toBe(false);

    // undo
    const undoResult = await manager.undo();
    expect(undoResult.error).toBeUndefined();
    expect(undoResult.label).toBe('改名为 B');
    expect(state).toBe('A');
    expect(manager.canUndo()).toBe(false);
    expect(manager.canRedo()).toBe(true);

    // redo
    const redoResult = await manager.redo();
    expect(redoResult.error).toBeUndefined();
    expect(redoResult.label).toBe('改名为 B');
    expect(state).toBe('B');
    expect(manager.canUndo()).toBe(true);
    expect(manager.canRedo()).toBe(false);
  });

  it('新 push 清空 redo 栈', async () => {
    const manager = new CanvasUndoManager();
    const entry1: CanvasUndoEntry = {
      id: '1',
      label: '操作1',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };
    const entry2: CanvasUndoEntry = {
      id: '2',
      label: '操作2',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };

    manager.push(entry1);
    await manager.undo();
    expect(manager.canRedo()).toBe(true);

    // 新 push 应清空 redo
    manager.push(entry2);
    expect(manager.canRedo()).toBe(false);
  });

  it('栈长超 100 从底部弹出（FIFO）', () => {
    const manager = new CanvasUndoManager();
    const entries: CanvasUndoEntry[] = Array.from({ length: 105 }, (_, i) => ({
      id: String(i),
      label: `操作${i}`,
      source: 'user' as const,
      undo: async () => {},
      redo: async () => {},
    }));

    entries.forEach(e => manager.push(e));

    const state = manager._getState();
    expect(state.userStack.length).toBe(100);
    // 最早的 5 个被弹出
    expect(state.userStack[0].id).toBe('5');
    expect(state.userStack[99].id).toBe('104');
  });

  it('undo 抛错时条目丢弃', async () => {
    const manager = new CanvasUndoManager();
    const entry: CanvasUndoEntry = {
      id: '1',
      label: '失败操作',
      source: 'user',
      undo: async () => { throw new Error('网络错误'); },
      redo: async () => {},
    };

    manager.push(entry);
    expect(manager.canUndo()).toBe(true);

    const result = await manager.undo();
    expect(result.error).toContain('撤销失败');
    expect(manager.canUndo()).toBe(false); // 条目已丢弃
    expect(manager.canRedo()).toBe(false); // 不入 redo 栈
  });

  it('redo 抛错时条目丢弃', async () => {
    const manager = new CanvasUndoManager();
    const entry: CanvasUndoEntry = {
      id: '1',
      label: '失败操作',
      source: 'user',
      undo: async () => {},
      redo: async () => { throw new Error('数据库错误'); },
    };

    manager.push(entry);
    await manager.undo();
    expect(manager.canRedo()).toBe(true);

    const result = await manager.redo();
    expect(result.error).toContain('重做失败');
    expect(manager.canRedo()).toBe(false); // 条目已丢弃
    expect(manager.canUndo()).toBe(false); // 不再入 undo 栈
  });

  it('空栈 undo/redo 返回错误', async () => {
    const manager = new CanvasUndoManager();

    const undoResult = await manager.undo();
    expect(undoResult.error).toContain('没有可撤销');

    const redoResult = await manager.redo();
    expect(redoResult.error).toContain('没有可重做');
  });

  it('clear 清空所有栈', async () => {
    const manager = new CanvasUndoManager();
    const entry: CanvasUndoEntry = {
      id: '1',
      label: '操作',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };

    manager.push(entry);
    await manager.undo();

    manager.clear();
    expect(manager.canUndo()).toBe(false);
    expect(manager.canRedo()).toBe(false);
  });

  it('计数方法（undoCount / redoCount）', async () => {
    const manager = new CanvasUndoManager();
    const entry1: CanvasUndoEntry = {
      id: '1',
      label: '操作1',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };
    const entry2: CanvasUndoEntry = {
      id: '2',
      label: '操作2',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };

    manager.push(entry1);
    manager.push(entry2);
    expect(manager.undoCount()).toBe(2);
    expect(manager.redoCount()).toBe(0);

    await manager.undo();
    expect(manager.undoCount()).toBe(1);
    expect(manager.redoCount()).toBe(1);

    await manager.undo();
    expect(manager.undoCount()).toBe(0);
    expect(manager.redoCount()).toBe(2);
  });

  it('auto 源的条目与 user 栈隔离', async () => {
    const manager = new CanvasUndoManager();
    const userEntry: CanvasUndoEntry = {
      id: '1',
      label: '用户操作',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };
    const autoEntry: CanvasUndoEntry = {
      id: '2',
      label: 'Agent 操作',
      source: 'auto',
      undo: async () => {},
      redo: async () => {},
    };

    manager.push(userEntry);
    manager.push(autoEntry);

    // 公开 API 只用 user 栈
    expect(manager.undoCount()).toBe(1); // 只计 user
    const state = manager._getState();
    expect(state.userStack.length).toBe(1);
    expect(state.autoStack.length).toBe(1);
  });

  it('G3：auto 源不清 redo 栈（预留栈不影响用户重做历史）', async () => {
    const manager = new CanvasUndoManager();
    const userEntry: CanvasUndoEntry = {
      id: '1',
      label: '用户操作',
      source: 'user',
      undo: async () => {},
      redo: async () => {},
    };
    const autoEntry: CanvasUndoEntry = {
      id: '2',
      label: 'auto 操作',
      source: 'auto',
      undo: async () => {},
      redo: async () => {},
    };

    // 1. push user 操作
    manager.push(userEntry);
    expect(manager.canRedo()).toBe(false);

    // 2. undo user 操作，redo 栈有内容
    await manager.undo();
    expect(manager.canRedo()).toBe(true);

    // 3. push auto 操作，不应清空 redo 栈
    manager.push(autoEntry);
    expect(manager.canRedo()).toBe(true); // redo 栈应保留

    // 验证可以重做 user 操作
    const redoResult = await manager.redo();
    expect(redoResult.error).toBeUndefined();
    expect(redoResult.label).toBe('用户操作');
  });

  it('BEV-333 / F5：并发防护——busy 期间第二次 undo 被拒', async () => {
    const manager = new CanvasUndoManager();
    let undoExecuting = false;
    const entry: CanvasUndoEntry = {
      id: '1',
      label: '慢速操作',
      source: 'user',
      undo: async () => {
        undoExecuting = true;
        await new Promise(resolve => setTimeout(resolve, 50));
        undoExecuting = false;
      },
      redo: async () => {},
    };

    manager.push(entry);

    // 第一个 undo 启动
    const promise1 = manager.undo();
    // 给它一点时间进入 busy 状态
    await new Promise(resolve => setTimeout(resolve, 10));
    // 在 busy 期间尝试第二个 undo，应被拒
    const promise2 = manager.undo();

    const result1 = await promise1;
    const result2 = await promise2;

    expect(result1.error).toBeUndefined(); // 第一个成功
    expect(result1.label).toBe('慢速操作');
    expect(result2.error).toContain('还在执行'); // 第二个被拒
    expect(undoExecuting).toBe(false); // 最终没有执行状态了
  });
});
