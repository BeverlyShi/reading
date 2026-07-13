/**
 * useCanvasKeyboard —— 画布键盘快捷键（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - 选中簇 + Delete/Backspace → 统一删除入口（按偏好决定是否弹确认框）
 * - 选中节点 + Delete/Backspace → 删节点（BEV-153）
 * - Esc → 逐级退出（关浮层 → 清选中；级联逻辑在 CanvasInner.handleEscape）
 * （旧「Enter 成簇」BEV-178 已随游离节点退役拆除——BEV-333 公民统一）
 *
 * 各处一律在输入/编辑态（INPUT/TEXTAREA/contentEditable）内不误触。既有三处依赖数组与原实现逐字一致。
 */
import { useEffect } from 'react';

export function useCanvasKeyboard(opts: {
  selectedClusterId: string | null;
  requestDeleteCluster: (id: string) => void;
  selectedNodeId: string | null;
  handleDeleteNode: () => void;
  handleEscape: () => void;
}) {
  const {
    selectedClusterId, requestDeleteCluster,
    selectedNodeId, handleDeleteNode,
    handleEscape,
  } = opts;

  // 选中簇后按 Delete / Backspace → 走统一删除入口（按偏好决定是否弹确认框）
  useEffect(() => {
    if (!selectedClusterId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      requestDeleteCluster(selectedClusterId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedClusterId, requestDeleteCluster]);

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
}
