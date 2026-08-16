/**
 * useIslandLayout —— BEV-274 群岛模式布局（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * 岛 → 该岛全部簇（顶层主题簇 + 后代子簇）→ 装箱布局。已落位/pin 的岛用各自坐标不再参与装箱
 * （拖一个不扰动其它）；仅「从未落位」的岛装箱后一次性落位。含语义分组「整理」、pin 切换、冷启动兜底分组。
 *
 * clusters/islands/pendingPlacementIds 与岛写操作内部自取；clusterById/foldedNodes/inFocus/islandMode 由 CanvasInner 传入。
 * regrouping 进行态与 islandPlacedRef 落位守卫为本 hook 内部状态。依赖数组与原实现逐字一致。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildIslandLayout, orderIslandsByLinks, type IslandInput } from '../canvasIslands';
import { estimateCanvasNodeSize, CARD_NODE_W, CARD_HEAD_PILL, EMPTY_CLUSTER_H } from '../canvasLayout';
import { estimateCardSize } from '../ConclusionCardNode';
import { isCardStack, TREE_SIZE, type CollapseState } from '../canvasTree';
import { UNASSIGNED_ISLAND } from '../constants';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

export function useIslandLayout(opts: {
  clusterById: Map<string, CanvasCluster>;
  foldedNodes: CanvasNode[];
  inFocus: boolean;
  islandMode: boolean;
  /** 研究主题的大纲镜头：所有正式大纲节点复用完整 CanvasNode 卡片。 */
  outlineMode?: boolean;
  /** 大纲 2.0：簇 → 材料（渲染层同一份，见 useClusterMaterials）；缺省 = 无材料 */
  materialsByCluster?: Map<string, ReadonlyArray<{ id: string; content: string }>>;
  /** 大纲 2.0：簇 → 语义关系条数（渲染层同一份，见 CanvasInner）；缺省 = 无关系 */
  relationCountByCluster?: Map<string, number>;
}) {
  const { clusterById, foldedNodes, inFocus, islandMode, outlineMode = false, materialsByCluster, relationCountByCluster } = opts;
  const clusters = useCanvasStore(s => s.clusters);
  const islands = useCanvasStore(s => s.islands);
  const pendingPlacementIds = useCanvasStore(s => s.pendingPlacementIds);
  const regroupIslands = useCanvasStore(s => s.regroupIslands);
  const restoreIslandSnapshot = useCanvasStore(s => s.restoreIslandSnapshot);
  const updateIslandTitle = useCanvasStore(s => s.updateIslandTitle);
  const updateIslandPosition = useCanvasStore(s => s.updateIslandPosition);
  const showCanvasNotice = useCanvasStore(s => s.showCanvasNotice);
  const [regrouping, setRegrouping] = useState(false);

  // ── 岛 → 该岛全部簇（顶层主题簇 + 后代子簇）──────────
  // 顶层主题簇带 island_id；子簇随父簇所属岛（不单独落 island_id），故按子树整体归岛。
  const clustersByIsland = useMemo(() => {
    const childrenOf = new Map<string, CanvasCluster[]>();
    for (const c of clusters) {
      if (c.parentClusterId == null) continue;
      const arr = childrenOf.get(c.parentClusterId) ?? [];
      arr.push(c); childrenOf.set(c.parentClusterId, arr);
    }
    const subtree = (root: CanvasCluster): CanvasCluster[] => {
      const acc: CanvasCluster[] = [];
      const walk = (n: CanvasCluster) => { acc.push(n); for (const ch of childrenOf.get(n.id) ?? []) walk(ch); };
      walk(root);
      return acc;
    };
    const m = new Map<string, CanvasCluster[]>();
    for (const isl of islands) m.set(isl.id, []);
    let hasUnassigned = false;
    for (const top of clusters) {
      if (top.parentClusterId != null) continue; // 只从顶层主题簇展开子树
      const key = top.islandId && m.has(top.islandId) ? top.islandId : UNASSIGNED_ISLAND;
      if (key === UNASSIGNED_ISLAND) hasUnassigned = true;
      const arr = m.get(key) ?? [];
      arr.push(...subtree(top)); m.set(key, arr);
    }
    return { map: m, hasUnassigned };
  }, [clusters, islands]);

  const islandInputs = useMemo<IslandInput[]>(() => {
    // fixed = 已落位（有确定坐标）或被 pin。已落位的岛用各自坐标、不再参与装箱 →
    // 拖一个不影响其它（稳定 > 视觉平衡）。仅「从未落位」的岛（坐标 0,0 且未 pin）才装箱。
    const arr: IslandInput[] = islands.map(i => ({
      id: i.id, title: i.title,
      fixed: i.positionLocked || i.positionX !== 0 || i.positionY !== 0,
      x: i.positionX, y: i.positionY,
    }));
    if (clustersByIsland.hasUnassigned) {
      // 暂存桶标题随内容变（BEV-277/T7）：含「正在落位判定」的簇 → 显示「识别中」；否则才是真正的「未分组」。
      const unassigned = clustersByIsland.map.get(UNASSIGNED_ISLAND) ?? [];
      const placing = unassigned.some(c => c.parentClusterId == null && pendingPlacementIds.has(c.id));
      arr.push({ id: UNASSIGNED_ISLAND, title: placing ? '识别中' : '未分组' });
    }
    return arr;
  }, [islands, clustersByIsland.hasUnassigned, clustersByIsland.map, pendingPlacementIds]);

  // BEV-285 阶段2：卡簇按 archetype + 要点数估算尺寸喂给布局，避免与邻居重叠。
  // BEV-305：树形干支脉络岛中的子簇（胶囊）单行 pill 定高（40px）；
  // 大纲 2.0：卡片簇的卡头改为按陈述句行数 + 卡底入口区估高（不再定高 40）。
  const cardSizeOf = useCallback((cid: string) => {
    const c = clusterById.get(cid);
    // 完整 CanvasNode 卡片必须先估高；研究主题下子级和存量无 archetype 大纲节点也走这里。
    if (c && isCardStack(c, outlineMode)) {
      const nodesOf = foldedNodes
        .filter(n => n.clusterId === cid)
        .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
      // BEV-333 右键新建簇：0 成员空簇渲 EmptyClusterNode 底板（标题行 + 虚线 CTA），给定高
      if (nodesOf.length === 0) return { w: CARD_NODE_W, h: EMPTY_CLUSTER_H };
      const GAP = 12;
      let h = 0;
      // 卡头（nodesOf[0]，orderIndex 最小）按陈述句行数估高；非卡头维持旧估高（结论+摘要+积木）。
      // 进出进回归：卡恒折叠估高（渲染层同口径），存量 cardExpanded=true 不再撑大槽位。
      // 大纲 2.0：卡头另算卡底入口区（材料 / 关系入口行 + 材料展开正文，cardExpanded 即材料展开态）
      // ——渲染层同口径，否则展开材料的卡会撑出岛外。卡宽给 CARD_NODE_W：card 簇恒是顶层簇
      //（isCardStack 判据），layoutSpineTree 的按深度收窄对它不生效。
      const materials = materialsByCluster?.get(cid);
      const relations = relationCountByCluster?.get(cid) ?? 0;
      for (const n of nodesOf) {
        h += n === nodesOf[0]
          ? estimateCanvasNodeSize(n, false, c.title ?? '', {
            materials, materialsExpanded: !!c.cardExpanded, relations, width: CARD_NODE_W,
          }).h + GAP
          : estimateCanvasNodeSize(n, false).h + GAP;
      }
      return { w: CARD_NODE_W, h: Math.max(h - GAP, CARD_HEAD_PILL) };
    }
    // 单书旧群岛的子簇继续是 40px 胶囊，保持兼容。
    if (c?.parentClusterId != null) {
      return { w: CARD_NODE_W, h: CARD_HEAD_PILL };
    }
    if (c?.archetype) {
      const nodesOf = foldedNodes.filter(n => n.clusterId === cid);
      const base = estimateCardSize(c.archetype, nodesOf.length, !!c.cardExpanded);
      // BEV-285 阶段2：展开态下，带内联子卡的要点要额外预留高度（纯估算，不测量，避免回流）。
      let extra = 0;
      if (c.cardExpanded) {
        for (const n of nodesOf) {
          const sc = n.detail?.subCard;
          if (sc) extra += 46 + sc.items.length * 34 + 12;
        }
        if (c.loopNote) extra += 32; // BEV-294：chain 卡末尾回环说明一行
      }
      return { w: base.w, h: base.h + extra };
    }
    return { w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h };
  }, [clusterById, foldedNodes, materialsByCluster, outlineMode, relationCountByCluster]);

  // BEV-295：群岛模式的折叠状态——子簇（胶囊）不展开其后代子树，逐层下钻（详情页内导航）。
  // BEV-305：树形干支脉络后，折叠的唯一事实源是 cluster.collapsed（v46 列，站点点击切换）。
  // 旧「子簇恒胶囊 → 全部子簇进 collapsedClusters」的强制集合已退役——保留它会把
  // 「点子簇站点展开孙簇」永远压回折叠（spine 布局按 collapsed || 集合判定），≥3 层嵌套失效。
  const islandCollapse = useMemo<CollapseState>(() => ({
    topicCollapsed: false,
    collapsedSources: new Set(),
    collapsedClusters: new Set(),
  }), []);
  const islandLayout = useMemo(
    () => (islandMode && !inFocus
      ? buildIslandLayout(islandInputs, clustersByIsland.map, islandCollapse, cardSizeOf, outlineMode)
      : null),
    [islandMode, inFocus, islandInputs, clustersByIsland.map, islandCollapse, cardSizeOf, outlineMode],
  );
  // 岛 → 顶层主题簇数（角标用）
  const topCountByIsland = useMemo(() => {
    const m = new Map<string, number>();
    for (const [iid, cs] of clustersByIsland.map) m.set(iid, cs.filter(c => c.parentClusterId == null).length);
    return m;
  }, [clustersByIsland.map]);

  // BEV-305：岛 → 成员卡总数（岛头「N 簇 · N 卡」）。按 clustersByIsland 的岛归属统计
  // 全部簇（含子簇、含折叠中的簇——统计的是内容量，不随折叠态变），单趟预聚合防 O(岛×簇×节点)。
  const cardCountByIsland = useMemo(() => {
    const perCluster = new Map<string, number>();
    for (const n of foldedNodes) {
      if (n.clusterId == null) continue;
      perCluster.set(n.clusterId, (perCluster.get(n.clusterId) ?? 0) + 1);
    }
    const m = new Map<string, number>();
    for (const [iid, cs] of clustersByIsland.map) {
      let total = 0;
      for (const c of cs) total += perCluster.get(c.id) ?? 0;
      m.set(iid, total);
    }
    return m;
  }, [clustersByIsland.map, foldedNodes]);

  // 岛 → 全部簇总数（含子簇）。单簇岛底板隐形化用（totalClusterCount===1 时不可见）。
  const totalClusterCountByIsland = useMemo(() => {
    const m = new Map<string, number>();
    for (const [iid, cs] of clustersByIsland.map) {
      m.set(iid, cs.length);
    }
    return m;
  }, [clustersByIsland.map]);

  const islandById = useMemo(() => new Map(islands.map(i => [i.id, i])), [islands]);

  const handleSaveIslandTitle = useCallback((islandId: string, title: string) => {
    void updateIslandTitle(islandId, title);
    // BEV-333 右键新建簇：空的单簇岛「岛名即簇名」——同步写簇 title，首个节点建成后卡头显示同名
    const st = useCanvasStore.getState();
    const cs = st.clusters.filter(c => c.islandId === islandId);
    if (cs.length === 1 && !st.nodes.some(n => n.clusterId === cs[0].id)) {
      void st.updateClusterTitle(cs[0].id, title);
    }
  }, [updateIslandTitle]);

  // BEV-333 右键新建簇：空簇（岛内 0 卡）的删除按钮——逐簇删行；
  // 最后一簇删除时 canvasService.deleteCluster 的空岛回收会连岛一起清掉。
  const handleDeleteEmptyIsland = useCallback(async (islandId: string) => {
    const st = useCanvasStore.getState();
    const cs = st.clusters.filter(c => c.islandId === islandId);
    if (cs.some(c => st.nodes.some(n => n.clusterId === c.id))) return; // 兜底：有卡的岛不走删除路（走解散）
    try {
      for (const c of cs) await st.removeCluster(c.id);
      showCanvasNotice('已删除空簇');
    } catch (e) {
      console.error('[canvas] 删除空簇失败:', e);
      showCanvasNotice('删除失败，请重试', { tone: 'error' });
    }
  }, [showCanvasNotice]);

  // pin 切换：固定取当前布局位置落库（locked=true）；取消固定 → locked=false，下次布局重新参与装箱。
  const handleTogglePin = useCallback((islandId: string) => {
    const box = islandLayout?.islands.find(b => b.id === islandId);
    if (!box) return;
    const pinned = islandById.get(islandId)?.positionLocked ?? false;
    void updateIslandPosition(islandId, box.x, box.y, !pinned);
  }, [islandLayout, islandById, updateIslandPosition]);

  /**
   * 整理（重新分组）。PR2 起可撤销：整理前快照「岛行 + 顶层簇归属」，成功后 toast 给「撤销」——
   * 整理会删岛重建且全局重排，是画布上少数高破坏性操作，必须给回退口。
   * @param silent 冷启动兜底分岛（下方 effect）时置 true：首次自动建岛不是用户动作，不弹 toast
   */
  const handleRegroup = useCallback(async (silent = false) => {
    if (regrouping) return;
    setRegrouping(true);
    const st = useCanvasStore.getState();
    const snapIslands = st.islands.map(i => ({ ...i }));
    const snapAssign: Array<[string, string | null]> = st.clusters
      .filter(c => c.parentClusterId == null)
      .map(c => [c.id, c.islandId]);
    try {
      await regroupIslands();
      if (!silent) {
        showCanvasNotice('已按语义重新分组（固定的岛未动）', {
          action: { label: '撤销', onClick: () => { void restoreIslandSnapshot(snapIslands, snapAssign); } },
        });
      }
    } catch (e) {
      console.error('[canvas] 群岛分组失败:', e);
      showCanvasNotice('群岛分组失败', { tone: 'error' });
    } finally {
      setRegrouping(false);
    }
  }, [regrouping, regroupIslands, restoreIslandSnapshot, showCanvasNotice]);

  /**
   * 排列（一键对齐）：所有岛（含 pin）重新装箱写回位置。纯几何、不调模型、不改簇归属。
   * pin 标记保留（只更新坐标）；快照 (x,y,locked) 供 8s 撤销。返回是否成功（成功后调用方 fitView）。
   */
  const [arranging, setArranging] = useState(false);
  const handleArrange = useCallback(async (): Promise<boolean> => {
    if (arranging) return false;
    const st = useCanvasStore.getState();
    if (st.islands.length === 0) return false;
    setArranging(true);
    try {
      // 快照：撤销时原样写回
      const snap = st.islands.map(i => ({ id: i.id, x: i.positionX, y: i.positionY, locked: i.positionLocked }));
      // 全岛参与装箱：一律不带 fixed/x/y（pin 岛也重排——用户主动动作优先于 pin 的「别自动动我」）
      const inputs: IslandInput[] = islandInputs.map(i => ({ id: i.id, title: i.title }));
      // 岛级连线权重：跨岛边按岛对累计边数（两根线 → 权重 2，排得更近）。
      // 边端点通常是节点 id（查节点所属簇），簇连线端点是簇 id（直接查岛）→ 兜底把端点当簇 id 再查一次。
      const clusterToIsland = new Map<string, string>();
      for (const [iid, cs] of clustersByIsland.map) for (const c of cs) clusterToIsland.set(c.id, iid);
      const nodeCluster = new Map<string, string | null>();
      for (const n of st.nodes) nodeCluster.set(n.id, n.clusterId);
      const weights = new Map<string, number>();
      for (const e of st.edges) {
        const islandOf = (endpointId: string) => clusterToIsland.get(nodeCluster.get(endpointId) ?? endpointId) ?? clusterToIsland.get(endpointId);
        const ia = islandOf(e.sourceNodeId);
        const ib = islandOf(e.targetNodeId);
        if (!ia || !ib || ia === ib) continue;
        const k = ia < ib ? `${ia}|${ib}` : `${ib}|${ia}`;
        weights.set(k, (weights.get(k) ?? 0) + 1);
      }
      const ordered = orderIslandsByLinks(inputs, weights);
      const layout = buildIslandLayout(ordered, clustersByIsland.map, islandCollapse, cardSizeOf, outlineMode);
      const byId = new Map(st.islands.map(i => [i.id, i]));
      let moved = 0;
      for (const b of layout.islands) {
        if (b.id === UNASSIGNED_ISLAND) continue; // 暂存桶无 DB 行，不落库
        const isl = byId.get(b.id);
        if (!isl) continue;
        // +40 避开 (0,0) 未落位哨兵（与下方初始落位 effect 同款）；locked 显式传原值——
        // updateIslandPosition 默认 locked=true，漏传会把所有岛顺手 pin 上
        await updateIslandPosition(b.id, b.x + 40, b.y + 40, isl.positionLocked);
        moved++;
      }
      showCanvasNotice(`已重新排列 ${moved} 个分组`, {
        action: { label: '撤销', onClick: () => {
          void (async () => {
            for (const s of snap) await updateIslandPosition(s.id, s.x, s.y, s.locked);
          })();
        } },
      });
      return true;
    } catch (e) {
      console.error('[canvas] 排列失败:', e);
      showCanvasNotice('排列失败', { tone: 'error' });
      return false;
    } finally {
      setArranging(false);
    }
  }, [arranging, islandInputs, clustersByIsland.map, islandCollapse, cardSizeOf, outlineMode, updateIslandPosition, showCanvasNotice]);

  /** BEV-333：解散岛（全层级拍平） */
  const handleDisband = useCallback(async (islandId: string) => {
    const st = useCanvasStore.getState();
    const island = st.islands.find(i => i.id === islandId);
    if (!island) return;

    const disbandResult = await st.disbandIsland(islandId);
    if (!disbandResult || disbandResult.error) {
      const message = disbandResult?.error?.message || '解散未完成，可尝试撤销恢复';
      showCanvasNotice(message, {
        tone: 'error',
        action: (disbandResult?.snapshot && disbandResult?.newIslandIds) ? {
          label: '撤销',
          onClick: () => {
            if (disbandResult.snapshot && disbandResult.newIslandIds) {
              void st.undoDisband(disbandResult.snapshot, disbandResult.newIslandIds);
            }
          },
        } : undefined,
      });
      return;
    }

    // 成功
    const clusterCount = disbandResult.movedCount ?? 0;
    showCanvasNotice(`已解散簇「${island.title || '未命名'}」，${clusterCount} 个节点保留在原地`, {
      action: (disbandResult.snapshot && disbandResult.newIslandIds) ? {
        label: '撤销',
        onClick: () => {
          if (disbandResult.snapshot && disbandResult.newIslandIds) {
            void st.undoDisband(disbandResult.snapshot, disbandResult.newIslandIds);
          }
        },
      } : undefined,
    });
  }, [showCanvasNotice]);

  // 引导（BEV-277/T5 后）：进入群岛模式时若画布已有顶层簇却一个岛都没有（老的平铺画布首次进群岛），
  // 自动批量分组一次把它们装进岛。新提炼的簇已在提炼链按四态落岛，不靠这里——此 effect 只兜底冷启动。
  // 竞态防护：落卡瞬间「岛数仍为 0、但已冒出顶层簇」也满足下方条件，会与落位链（placeCandidateCluster
  // → createIslandForCluster）抢着给同一张新卡建岛，输的那个岛被剩成 0 簇空壳。故有簇正在落位判定
  //（pendingPlacementIds 非空）时一律让路：建岛交给落位链，此兜底待判定收尾后再按需触发。
  useEffect(() => {
    if (!islandMode || inFocus || regrouping) return;
    if (pendingPlacementIds.size > 0) return;
    if (islands.length > 0) return;
    if (!clusters.some(c => c.parentClusterId == null)) return;
    void handleRegroup(true); // 冷启动自动建岛：非用户动作，不弹撤销 toast
  }, [islandMode, inFocus, regrouping, pendingPlacementIds, islands.length, clusters, handleRegroup]);

  // 初始落位：把当前装箱出的无重叠位置一次性写给「从未落位」的岛（坐标 0,0 且未 pin）。
  // 落位后各岛持有确定坐标 → 之后拖一个不再触发其它岛重排。ref 防 StrictMode/异步窗口内重复提交。
  const islandPlacedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!islandMode) { islandPlacedRef.current.clear(); return; }
    if (!islandLayout || regrouping) return;
    for (const b of islandLayout.islands) {
      if (b.id === UNASSIGNED_ISLAND) continue;
      const i = islandById.get(b.id);
      if (!i || i.positionLocked) continue;
      if (i.positionX !== 0 || i.positionY !== 0) continue; // 已落位
      if (islandPlacedRef.current.has(b.id)) continue;
      islandPlacedRef.current.add(b.id);
      void updateIslandPosition(b.id, b.x + 40, b.y + 40, false); // +40 保证非 (0,0) → 视为已落位
    }
  }, [islandMode, islandLayout, regrouping, islandById, updateIslandPosition]);

  return {
    islandLayout, topCountByIsland, cardCountByIsland, totalClusterCountByIsland, islandById,
    handleSaveIslandTitle, handleTogglePin, handleDeleteEmptyIsland, handleRegroup, handleDisband, regrouping,
    handleArrange, arranging,
  };
}
