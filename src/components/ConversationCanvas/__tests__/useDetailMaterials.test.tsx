/**
 * useDetailMaterials.test.tsx — 内容卡里的材料读写（大纲 2.0 · 批次二）
 *
 * 验收：打开内容卡取该观点的材料；卡内改积木 = 改这条材料（双写 + 来源转「用户编辑过」）；
 * 「＋ 添加内容」= 新增一条材料（来源 'user'，排在末尾）；增删后通知上层重取卡底计数。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { CanvasMaterial, Section } from '@/services/canvasService';

const loadMaterials = vi.fn<(clusterId: string) => Promise<CanvasMaterial[]>>();
const updateMaterialContent = vi.fn().mockResolvedValue(undefined);
const insertMaterial = vi.fn().mockResolvedValue(undefined);
const deleteMaterial = vi.fn().mockResolvedValue(undefined);
vi.mock('@/services/canvas/materials', () => ({
  MATERIAL_ORDER_GAP: 1000,
  loadMaterials: (clusterId: string) => loadMaterials(clusterId),
  updateMaterialContent: (...args: unknown[]) => updateMaterialContent(...args),
  insertMaterial: (...args: unknown[]) => insertMaterial(...args),
  deleteMaterial: (...args: unknown[]) => deleteMaterial(...args),
}));

const { useDetailMaterials } = await import('../hooks/useDetailMaterials');

const mat = (id: string, over: Partial<CanvasMaterial> = {}): CanvasMaterial => ({
  id, clusterId: 'c1', content: '归纳后的材料',
  block: { type: 'text', title: '主题', body: '归纳后的材料' },
  role: null, sourceMessageId: 'msg1', origin: 'ai', orderIndex: 1000, createdAt: 1, ...over,
});

beforeEach(() => {
  loadMaterials.mockReset();
  loadMaterials.mockResolvedValue([]);
  updateMaterialContent.mockClear();
  insertMaterial.mockClear();
  deleteMaterial.mockClear();
});

describe('useDetailMaterials', () => {
  it('打开内容卡取该观点的材料；没有簇不发查询', async () => {
    loadMaterials.mockResolvedValue([mat('m1'), mat('m2', { orderIndex: 2000 })]);
    const { result } = renderHook(() => useDetailMaterials('c1'));

    await waitFor(() => expect(result.current.materials).toHaveLength(2));
    expect(loadMaterials).toHaveBeenCalledWith('c1');

    const closed = renderHook(() => useDetailMaterials(null));
    expect(closed.result.current.materials).toEqual([]);
    expect(loadMaterials).toHaveBeenCalledTimes(1);
  });

  it('改积木 → 双写（压平 content + block）且来源转 user-edited', async () => {
    loadMaterials.mockResolvedValue([mat('m1')]);
    const { result } = renderHook(() => useDetailMaterials('c1'));
    await waitFor(() => expect(result.current.materials).toHaveLength(1));

    const next: Section = { type: 'list', title: '三步法', items: ['检视', '分析', '主题'] };
    act(() => result.current.handleSaveMaterial('m1', next));

    expect(updateMaterialContent).toHaveBeenCalledWith('m1', '三步法\n检视\n分析\n主题', next, 'user-edited');
    expect(result.current.materials[0].origin).toBe('user-edited');
    expect(result.current.materials[0].block).toEqual(next);
  });

  it('用户手加的材料改完仍记 user（不降级成 user-edited）', async () => {
    loadMaterials.mockResolvedValue([mat('m1', { origin: 'user' })]);
    const { result } = renderHook(() => useDetailMaterials('c1'));
    await waitFor(() => expect(result.current.materials).toHaveLength(1));

    act(() => result.current.handleSaveMaterial('m1', { type: 'text', title: '', body: '改过' }));
    expect(updateMaterialContent).toHaveBeenCalledWith('m1', '改过', expect.anything(), 'user');
  });

  it('＋ 添加内容 = 新增一条材料：来源 user、排在末尾、通知上层重取计数', async () => {
    loadMaterials.mockResolvedValue([mat('m1', { orderIndex: 2000 })]);
    const onChanged = vi.fn();
    const { result } = renderHook(() => useDetailMaterials('c1', onChanged));
    await waitFor(() => expect(result.current.materials).toHaveLength(1));

    act(() => result.current.handleAddMaterial('quote'));

    expect(result.current.materials).toHaveLength(2);
    const added = insertMaterial.mock.calls[0][0] as CanvasMaterial;
    expect(added.clusterId).toBe('c1');
    expect(added.origin).toBe('user');
    expect(added.orderIndex).toBe(3000);
    expect(added.block?.type).toBe('quote');
    expect(added.sourceMessageId).toBeNull();
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it('删材料 → 硬删并通知上层重取计数', async () => {
    loadMaterials.mockResolvedValue([mat('m1')]);
    const onChanged = vi.fn();
    const { result } = renderHook(() => useDetailMaterials('c1', onChanged));
    await waitFor(() => expect(result.current.materials).toHaveLength(1));

    act(() => result.current.handleDeleteMaterial('m1'));

    expect(deleteMaterial).toHaveBeenCalledWith('m1');
    expect(result.current.materials).toEqual([]);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });
});
