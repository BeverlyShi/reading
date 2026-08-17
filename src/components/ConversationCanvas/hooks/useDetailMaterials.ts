/**
 * useDetailMaterials —— 聚焦内容卡的材料读写（大纲 2.0 · 批次二「材料积木化」）
 *
 * 材料的正式呈现只有内容卡这一处：打开某个观点的内容卡时取它名下的材料（order_index 升序，
 * 口径同 loadMaterials），每条材料 = 一个积木分节。卡内改积木 = 改这条材料（双写 block +
 * 压平 content），来源随之记为用户痕迹 —— Agent 之后再动它自动升为高风险（changePlanRisk）。
 *
 * 写入后本地即时更新，不等重取；材料条数变化经 onChanged 通知上层（画布卡底计数入口重取）。
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  deleteMaterial, insertMaterial, loadMaterials, updateMaterialContent, MATERIAL_ORDER_GAP,
} from '@/services/canvas/materials';
import { flattenMaterialBlock } from '@/services/canvas/materialBlock';
import { defaultSection } from '../canvasNodeSections';
import type { CanvasMaterial, Section } from '@/services/canvasService';

export function useDetailMaterials(clusterId: string | null, onChanged?: () => void) {
  const [materials, setMaterials] = useState<CanvasMaterial[]>([]);

  useEffect(() => {
    if (!clusterId) { setMaterials([]); return; }
    let alive = true;
    loadMaterials(clusterId)
      .then(rows => { if (alive) setMaterials(rows); })
      .catch(e => console.warn('[canvas] 读取材料失败:', e));
    return () => { alive = false; };
  }, [clusterId]);

  // 改一条材料的积木：用户手加的材料仍记 'user'，AI 归纳的改过一次即 'user-edited'
  const handleSaveMaterial = useCallback((id: string, block: Section) => {
    const origin = materials.find(m => m.id === id)?.origin === 'user' ? 'user' : 'user-edited';
    const content = flattenMaterialBlock(block);
    setMaterials(prev => prev.map(m => (m.id === id ? { ...m, block, content, origin } : m)));
    updateMaterialContent(id, content, block, origin).catch(err => {
      console.error('[canvas] 保存材料失败:', err);
      toast('保存失败，请重试');
    });
  }, [materials]);

  // 卡内「＋ 添加内容」= 手工新增一条材料（空积木，来源 'user'，排在末尾）
  const handleAddMaterial = useCallback((type: Section['type']) => {
    if (!clusterId) return;
    const last = materials[materials.length - 1]?.orderIndex ?? 0;
    const block = defaultSection(type);
    const material: CanvasMaterial = {
      id: crypto.randomUUID(),
      clusterId,
      content: flattenMaterialBlock(block),
      block,
      role: null,
      sourceMessageId: null,
      origin: 'user',
      orderIndex: last + MATERIAL_ORDER_GAP,
      createdAt: Date.now(),
    };
    setMaterials(prev => [...prev, material]);
    insertMaterial(material)
      .then(() => onChanged?.())
      .catch(err => {
        console.error('[canvas] 新增材料失败:', err);
        toast('新增材料失败，请重试');
      });
  }, [clusterId, materials, onChanged]);

  const handleDeleteMaterial = useCallback((id: string) => {
    setMaterials(prev => prev.filter(m => m.id !== id));
    deleteMaterial(id)
      .then(() => onChanged?.())
      .catch(err => {
        console.error('[canvas] 删除材料失败:', err);
        toast('删除失败，请重试');
      });
  }, [onChanged]);

  return { materials, handleSaveMaterial, handleAddMaterial, handleDeleteMaterial };
}
