/**
 * canvasUndo.ts — 画布统一撤销栈基础设施（BEV-333）
 *
 * 命令模式：每个操作捕获逆操作闭包，含 DB 回写 + store 同步。
 * 双栈分离：user/auto 栈隔离（本期仅 user 实装）。
 * 纯内存零迁移：栈长上限 100，超出从底部 FIFO 弹出。
 */

export interface CanvasUndoEntry {
  /** 唯一标识（UUID，仅内部用）*/
  id: string;
  /** 给 toast 用的人话描述，如「重命名节点」 */
  label: string;
  /** 操作来源：user=用户手动，auto=Agent（本期留预留，不实装消费） */
  source: 'user' | 'auto';
  /** 逆操作：回写 DB + 更新 store。抛错时条目丢弃。 */
  undo: () => Promise<void>;
  /** 重放：同样回写 DB + 更新 store */
  redo: () => Promise<void>;
}

/**
 * BEV-333 / F2：工厂函数，消除样板。S2-S5 接入撤销一律用这个入口。
 */
export function createUndoEntry(
  label: string,
  undo: () => Promise<void>,
  redo: () => Promise<void>,
): CanvasUndoEntry {
  return {
    id: crypto.randomUUID(),
    label,
    source: 'user',
    undo,
    redo,
  };
}

/**
 * 双栈管理（user 栈入门、auto 栈预留）。
 * 纯函数 + 轻量，无 React 依赖、便于单测。
 */
export class CanvasUndoManager {
  private userStack: CanvasUndoEntry[] = [];
  private autoStack: CanvasUndoEntry[] = [];
  private redoStack: CanvasUndoEntry[] = [];
  private readonly MAX_STACK_SIZE = 100;
  private busy = false; // BEV-333 / F5：并发防护，undo/redo 互斥

  /**
   * 压入新操作（user 来源清空 redo 栈，auto 预留不影响用户重做历史；上限 100 FIFO）
   */
  push(entry: CanvasUndoEntry): void {
    // G3：仅 user 来源清 redo——auto 栈预留不影响用户重做历史
    if (entry.source === 'user') {
      this.redoStack = [];
    }

    // 按来源分栈
    const targetStack = entry.source === 'auto' ? this.autoStack : this.userStack;

    targetStack.push(entry);

    // 超出上限从底部弹出
    if (targetStack.length > this.MAX_STACK_SIZE) {
      targetStack.shift();
    }
  }

  /**
   * 执行撤销（从 user 栈弹顶 → 调 undo() → 入 redo 栈）
   * @returns { error, label } 成功返回 label，失败返回错误信息
   */
  async undo(): Promise<{ error?: string; label?: string }> {
    // BEV-333 / F5：并发防护
    if (this.busy) {
      return { error: '上一步撤销还在执行' };
    }

    const entry = this.userStack.pop();
    if (!entry) {
      return { error: '没有可撤销的操作' };
    }

    this.busy = true;
    try {
      await entry.undo();
      this.redoStack.push(entry);
      return { label: entry.label };
    } catch (err) {
      // 撤销失败：条目丢弃不留在栈里
      const msg = err instanceof Error ? err.message : String(err);
      return { error: `撤销失败：${msg}` };
    } finally {
      this.busy = false;
    }
  }

  /**
   * 执行重做（从 redo 栈弹顶 → 调 redo() → 入 user 栈）
   * @returns { error, label } 成功返回 label，失败返回错误信息
   */
  async redo(): Promise<{ error?: string; label?: string }> {
    // BEV-333 / F5：并发防护
    if (this.busy) {
      return { error: '上一步重做还在执行' };
    }

    const entry = this.redoStack.pop();
    if (!entry) {
      return { error: '没有可重做的操作' };
    }

    this.busy = true;
    try {
      await entry.redo();
      this.userStack.push(entry);
      return { label: entry.label };
    } catch (err) {
      // 重做失败：条目丢弃
      const msg = err instanceof Error ? err.message : String(err);
      return { error: `重做失败：${msg}` };
    } finally {
      this.busy = false;
    }
  }

  /**
   * 是否有可撤销的操作
   */
  canUndo(): boolean {
    return this.userStack.length > 0;
  }

  /**
   * 是否有可重做的操作
   */
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /**
   * 撤销栈深度（UI 用）
   */
  undoCount(): number {
    return this.userStack.length;
  }

  /**
   * 重做栈深度（UI 用）
   */
  redoCount(): number {
    return this.redoStack.length;
  }

  /**
   * 清空所有栈（镜头/范围切换时调）
   */
  clear(): void {
    this.userStack = [];
    this.autoStack = [];
    this.redoStack = [];
  }

  /**
   * 导出内部状态（仅测试用）
   */
  _getState() {
    return {
      userStack: [...this.userStack],
      autoStack: [...this.autoStack],
      redoStack: [...this.redoStack],
    };
  }
}
