/**
 * landFrameworkDimensions.test.ts — 框架型第二段落盘：父簇下建 N 个维度子簇
 *
 * 覆盖三条守卫（父簇不存在 / 父簇下已有子簇 / 父簇 userEdited）与正常落地
 *（N 个簇、sortKey 递增、sourceMessageId 与父簇一致、headline 为 null、outline 正确）。
 * 直接用真实 useCanvasStore（非 Tauri 环境下 svc.insertCluster 天然 no-op，只验证内存落地）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useCanvasStore } from '@/stores/canvasStore';
import { landFrameworkDimensions } from '@/components/ChatPanel/landing';
import type { CanvasCluster } from '@/services/canvasService';
import type { ExtractedDimension } from '@/services/cardExtractService';

const mkCluster = (over: Partial<CanvasCluster> & { id: string }): CanvasCluster => ({
  bookId: 'book1', projectId: null, sourceBookId: 'book1', sourceMessageId: 'msg1', sourceQuote: null,
  title: over.id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
  ...over,
});

const dims: ExtractedDimension[] = [
  { title: '维度一', items: ['子项 A', '子项 B'] },
  { title: '维度二', items: [] },
  { title: '维度三', items: ['子项 C'] },
];

beforeEach(() => {
  useCanvasStore.setState({ clusters: [], islands: [], nodes: [], edges: [], recentClusterId: null, pendingFocusClusterId: null });
});

describe('landFrameworkDimensions', () => {
  it('守卫：父簇不存在 → 返回空数组，不落地', async () => {
    const ids = await landFrameworkDimensions('missing', dims);
    expect(ids).toEqual([]);
    expect(useCanvasStore.getState().clusters).toHaveLength(0);
  });

  it('守卫：父簇下已有子簇（用户已手动加过维度）→ 放弃，返回空数组', async () => {
    useCanvasStore.setState({
      clusters: [
        mkCluster({ id: 'parent' }),
        mkCluster({ id: 'existing-child', parentClusterId: 'parent' }),
      ],
    });
    const ids = await landFrameworkDimensions('parent', dims);
    expect(ids).toEqual([]);
    expect(useCanvasStore.getState().clusters).toHaveLength(2);
  });

  it('守卫：父簇 userEdited 为真 → 返回空数组，不落地', async () => {
    useCanvasStore.setState({ clusters: [mkCluster({ id: 'parent', userEdited: true })] });
    const ids = await landFrameworkDimensions('parent', dims);
    expect(ids).toEqual([]);
    expect(useCanvasStore.getState().clusters).toHaveLength(1);
  });

  it('正常落地：N 个簇、sortKey 递增、sourceMessageId 与父簇一致、headline 为 null、outline 正确', async () => {
    useCanvasStore.setState({
      clusters: [mkCluster({ id: 'parent', sourceMessageId: 'msg-parent', sourceBookId: 'book1' })],
    });
    const ids = await landFrameworkDimensions('parent', dims);
    expect(ids).toHaveLength(3);

    const clusters = useCanvasStore.getState().clusters.filter(c => ids.includes(c.id));
    expect(clusters).toHaveLength(3);

    const byTitle = new Map(clusters.map(c => [c.title, c]));
    const d1 = byTitle.get('维度一')!;
    const d2 = byTitle.get('维度二')!;
    const d3 = byTitle.get('维度三')!;

    expect(d1.sortKey).toBe(0);
    expect(d2.sortKey).toBe(1);
    expect(d3.sortKey).toBe(2);

    for (const c of clusters) {
      expect(c.sourceMessageId).toBe('msg-parent');
      expect(c.headline).toBeNull();
      expect(c.parentClusterId).toBe('parent');
      expect(c.clusterSource).toBe('ai');
    }

    expect(d1.outline).toEqual(['子项 A', '子项 B']);
    expect(d2.outline).toBeNull(); // 空 items → null
    expect(d3.outline).toEqual(['子项 C']);
  });

  // 下面两条守的是 addCluster 的两个默认副作用——都不会报错，只会静默坏掉。
  it('不抢「新」标：recentClusterId 仍是框架头，不被最后一个维度顶掉', async () => {
    useCanvasStore.setState({
      clusters: [mkCluster({ id: 'parent', sourceMessageId: 'msg-parent' })],
      recentClusterId: 'parent',
    });
    await landFrameworkDimensions('parent', dims);
    // recentClusterId 每变一次，useCanvasExtract 就把 extractUndo 置空（:71-73）——
    // 若被维度顶掉，整批落完「撤销此次」当场消失。
    expect(useCanvasStore.getState().recentClusterId).toBe('parent');
  });

  it('不抢焦点：pendingFocusClusterId 批后还原，不停在最后一个维度上', async () => {
    useCanvasStore.setState({
      clusters: [mkCluster({ id: 'parent', sourceMessageId: 'msg-parent' })],
      pendingFocusClusterId: null,
    });
    await landFrameworkDimensions('parent', dims);
    // addCluster 无条件写 pendingFocusClusterId（不受 markRecent 管），
    // 不还原的话右栏会跳去一个空维度，而用户看的是框架头。
    expect(useCanvasStore.getState().pendingFocusClusterId).toBeNull();
  });
});
