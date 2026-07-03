/**
 * useCanvasKeyboard —— 画布键盘快捷键（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - 选中簇 + Delete/Backspace → 统一删除入口（按偏好决定是否弹确认框）
 * - 选中节点 + Delete/Backspace → 删节点（BEV-153）
 * - 框选 ≥2 游离节点 + Enter → 直接成簇（BEV-178）
 *
 * 三处一律在输入/编辑态（INPUT/TEXTAREA/contentEditable）内不误触。依赖数组与原实现逐字一致。
 */
import { useEffect } from 'react';

export function useCanvasKeyboard(opts: {
  selectedClusterId: string | null;
  requestDeleteCluster: (id: string) => void;
  selectedNodeId: string | null;
  handleDeleteNode: () => void;
  selectedFreeIds: Set<string>;
  handleFormCluster: () => void;
}) {
  const {
    selectedClusterId, requestDeleteCluster,
    selectedNodeId, handleDeleteNode,
    selectedFreeIds, handleFormCluster,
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
}
