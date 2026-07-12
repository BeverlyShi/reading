/**
 * useCanvasKeyboard —— 画布键盘快捷键（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - 选中簇 + Delete/Backspace → 统一删除入口（按偏好决定是否弹确认框）
 * - 选中节点 + Delete/Backspace → 删节点（BEV-153）
 * - 框选 ≥2 游离节点 + Enter → 直接成簇（BEV-178）
 * - Esc → 逐级退出（关浮层 → 退框选选中 → 清选中；级联逻辑在 CanvasInner.handleEscape）
 *
 * 各处一律在输入/编辑态（INPUT/TEXTAREA/contentEditable）内不误触。既有三处依赖数组与原实现逐字一致。
 */
import { useEffect } from 'react';

export function useCanvasKeyboard(opts: {
  selectedClusterId: string | null;
  handleDeleteNodeOrphanSink: (id: string) => void | Promise<void>;
  selectedNodeId: string | null;
  handleDeleteNode: () => void;
  selectedFreeIds: Set<string>;
  handleFormCluster: () => void;
  handleEscape: () => void;
  handleUndo?: () => Promise<void>;
  handleRedo?: () => Promise<void>;
}) {
  const {
    selectedClusterId, handleDeleteNodeOrphanSink,
    selectedNodeId, handleDeleteNode,
    selectedFreeIds, handleFormCluster,
    handleEscape,
    handleUndo,
    handleRedo,
  } = opts;

  // M1 修复：删簇统一到 handleDeleteNodeOrphanSink（删+沉底+撤销）
  useEffect(() => {
    if (!selectedClusterId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      void handleDeleteNodeOrphanSink(selectedClusterId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedClusterId, handleDeleteNodeOrphanSink]);

  // BEV-153：选中节点后按 Delete / Backspace → 删节点（输入态不误触）
  useEffect(() => {
    if (!selectedNodeId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      handleDeleteNode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedNodeId, handleDeleteNode]);

  // BEV-178：框选 ≥2 个游离节点后按 Enter → 直接成簇（替代「成簇」按钮）。
  // 用 Enter 而非 Delete/Backspace：后者已是删除快捷键，语义反向且易误操作。输入/编辑态不误触。
  useEffect(() => {
    if (selectedFreeIds.size < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      handleFormCluster();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedFreeIds, handleFormCluster]);

  // Esc → 逐级退出。defaultPrevented = 本次 Esc 已被更上层浮层（主题下拉/大纲浮层，capture 阶段
  // preventDefault）或 Radix Dialog 消费，此处让行，避免一键连退两级。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      handleEscape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleEscape]);

  // BEV-333：Cmd+Z / Ctrl+Z → 撤销；Shift+Cmd+Z / Shift+Ctrl+Z → 重做
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey;
      if (!isMeta) return;

      // 输入/编辑态不拦截（让浏览器原生撤销工作）
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;

      const key = e.key.toLowerCase();

      // Cmd+Z 撤销
      if (key === 'z' && !e.shiftKey && handleUndo) {
        e.preventDefault();
        void handleUndo();
        return;
      }

      // Shift+Cmd+Z 重做
      if (key === 'z' && e.shiftKey && handleRedo) {
        e.preventDefault();
        void handleRedo();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleUndo, handleRedo]);
}
