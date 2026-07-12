/**
 * useDisbandIsland — 解散簇 hook（BEV-335 S3）
 *
 * 行为：岛头按钮 → 解散（全层级拍平）→ 岛内每个 cluster（所有深度）各自成新岛，parentClusterId 全置 null，原岛删除。
 * 撤销恢复：硬删前捕获原岛/簇 islandId/parentClusterId/sortKey，undo 重建原岛 + 复原归属+层级 + 删新岛，redo 再解散一次。
 *
 * F1 修复：局部 run 对象避免串岛（连续解散 A 再 B 撤销 A 会按 B 的新岛列表删错）。
 */

import { useCallback } from 'react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { createUndoEntry } from '@/services/canvasUndo';
import { disbandIsland } from '@/services/canvasDeleteService';
import { undoDisbandIsland } from '@/services/canvasDeleteUndo';
import { packIslands, type PackItem, ISLAND_PAD, ISLAND_HEADER } from '../canvasIslands';
import { updateIslandPosition } from '@/services/canvasService';
import { isTauri } from '@/services/env';

export function useDisbandIsland() {
  const clusters = useCanvasStore(s => s.clusters);
  const islands = useCanvasStore(s => s.islands);
  const scope = useCanvasStore(s => s.scope);
  const pushUndo = useCanvasStore(s => s.pushUndo);

  const handleDisbandIsland = useCallback(
    async (islandId: string) => {
      if (!scope) return;

      try {
        const origIsland = islands.find(i => i.id === islandId);
        if (!origIsland) {
          toast.error('簇不存在');
          return;
        }

        // G1 退化保护：该岛只有单个节点（全层级），解散不会改变结构
        const allClustersInIsland = clusters.filter(c => c.islandId === islandId);
        if (allClustersInIsland.length <= 1) {
          toast.info('该簇只有一个节点，无可解散');
          return;
        }

        // 执行解散（全层级拍平：每个 cluster 各成新岛 + parent_cluster_id 置 null + 删原岛 + 捕获备份用于撤销）
        const { newIslands, origSnapshot, clusterIslandIdBackup } = await disbandIsland(
          scope,
          islandId,
          origIsland,
          clusters,
        );

        // T1: packIslands 落位 — 既有岛当固定障碍，新岛初锚原岛位置
        if (isTauri() && newIslands.length > 0) {
          try {
            // 估算岛内容尺寸（保守值；真实尺寸待后续布局精算）
            // 参照 buildIslandLayout 逻辑：总尺寸 = 内容 + padding*2 + header
            const CONTENT_W = 300;
            const CONTENT_H = 240;
            const estimatedW = CONTENT_W + ISLAND_PAD * 2;
            const estimatedH = CONTENT_H + ISLAND_HEADER + ISLAND_PAD * 2;

            // 构建完整 PackItem 列表：既有岛 fixed=true 作障碍，新岛 fixed=false
            const items: PackItem[] = [];

            // 既有岛（除被解散的）作固定障碍
            for (const isl of islands) {
              if (isl.id === islandId) continue; // 原岛被删，不加入
              items.push({
                id: isl.id,
                w: estimatedW,
                h: estimatedH,
                fixed: isl.positionLocked || isl.positionX !== 0 || isl.positionY !== 0,
                x: isl.positionX,
                y: isl.positionY,
              });
            }

            // 新岛：初锚原岛位置，fixed=false 让 packIslands 重排
            for (const island of newIslands) {
              items.push({
                id: island.id,
                w: estimatedW,
                h: estimatedH,
                fixed: false,
                x: origIsland.positionX,
                y: origIsland.positionY,
              });
            }

            // 调 packIslands 计算新坐标
            const positions = packIslands(items);

            // 写回每个新岛的位置
            for (const newIsland of newIslands) {
              const pos = positions.get(newIsland.id);
              if (pos) {
                await updateIslandPosition(newIsland.id, pos.x, pos.y, false);
              }
            }
          } catch (err) {
            console.warn('[canvas] packIslands 计算失败:', err);
            // 非致命错误，继续重新加载
          }
        }

        // F1 修复：局部 run 对象（闭包捕获），避免 useRef 跨操作污染
        const run = { newIslandIds: newIslands.map(isl => isl.id) };

        // 重新加载画布
        await useCanvasStore.getState().loadScope(scope);

        // 撤销栈：undo 恢复原岛 + 复原簇归属 + 删新岛，redo 再解散一次
        const entry = createUndoEntry(
          `解散簇「${origIsland.title}」`,
          async () => {
            await undoDisbandIsland(origSnapshot, clusterIslandIdBackup, run.newIslandIds);
            await useCanvasStore.getState().loadScope(scope);
          },
          async () => {
            const updated = useCanvasStore.getState();
            const { newIslands: redoNewIslands } = await disbandIsland(
              scope,
              islandId,
              origIsland,
              updated.clusters,
            );
            // redo 执行后更新 run，以便后续 undo 能删对
            run.newIslandIds = redoNewIslands.map(isl => isl.id);
            await useCanvasStore.getState().loadScope(scope);
          },
        );

        pushUndo(entry);

        // 通知用户
        toast.success(
          `已解散簇「${origIsland.title}」，${newIslands.length} 个节点全部独立`,
        );
      } catch (err) {
        console.error('[canvas] 解散簇失败:', err);
        toast.error(err instanceof Error ? err.message : '解散失败，请重试');
      }
    },
    [clusters, islands, scope, pushUndo],
  );

  return { handleDisbandIsland };
}
