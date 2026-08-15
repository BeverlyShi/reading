import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { reparentCluster } from '@/services/canvasClusterDedupService';
import { reprOf } from '@/services/canvas/repr';
import { mergeClusterInto } from '@/services/canvas/materialMerge';
import { placeCluster, islandNameUpgrade, SAFE_INDEPENDENT, type PlacementCluster, type PlacementIsland, type PlacementVerdict, type PlacementMode } from '@/services/canvasPlacementService';
import {
  clusterEmbedText, embedAndStoreCluster, recallSimilarClusters,
  RECALL_MIN_SIM, type ClusterEmbedSource,
} from '@/services/clusterEmbeddingService';
import { createIslandForCluster, assignClusterToIsland, setIslandTitleAuto, updateClusterExpanded, updateClusterSortKey } from '@/services/canvasService';
import type { CanvasEdge, CanvasScope } from '@/services/canvasService';
import type { ClusterSnapshot, ExtractUndo } from './types';

/**
 * BEV-277 落位判定（从 ChatPanel 外提，行为零改动）。
 * 是 fire-and-forget，且在 `await reload()` 之后才回头给撤销令牌打补丁——
 * 故不能靠返回值：撤销补丁经注入的 `patchUndo` 回调回写（内部含 newClusterId/messageId 匹配守卫）。
 */
export interface PlaceContext {
  /** 落岛锚点镜头兜底用：book.id */
  bookId: string;
  canvasScope?: CanvasScope;
  /** 撤销令牌补丁回调（useExtract 提供，含匹配守卫） */
  patchUndo: (candidateId: string, messageId: string, patch: Partial<ExtractUndo>) => void;
}

export interface PlaceResult {
  kind: 'none' | 'same_as' | 'child_of' | 'parallel' | 'independent';
  /** same_as 时返回：target 并前快照（供批量撤销）；dedupOnly 与单条路径都返回 */
  merge?: { targetClusterId: string; targetBefore: ClusterSnapshot };
}

export interface PlaceOptions {
  // 多卡总结批处理用：召回不可用/太弱/无关一律 no-op（不做全池兜底、不建岛）；
  // parallel 只在目标是保留岛（用户 pin/改名）时才进岛——非保留岛的分组交给随后的 regroupIslands，
  // 提前进/建会被 regroup 立刻推翻，纯浪费一次 LLM 调用。全程不弹 toast（批量场景噪音太大）。
  dedupOnly?: boolean;
  // 多卡总结批处理用：跳过内部 reload，由调用方在批处理末尾统一 reload 一次。
  skipReload?: boolean;
  // 框架头落位受限（禁 same_as / child_of）：same_as 会让 mergeClusterInto 把框架头
  // 当结论卡整合重写，框架结构当场消失；child_of 会把顶层认知路径挂到某张卡下面。
  mode?: PlacementMode;
}

// 候选已乐观落地为顶级簇后，异步对「按岛分组的已有簇清单」做一次语义判定，
// 四态各自落地——same_as 并入 / child_of 反挂 / parallel 进目标岛做兄弟 / independent 独立成新岛。
// siblingIds：与候选簇同一批生成的兄弟簇集合（多卡总结）。提取层已按话题做过语义切分，
// 同批兄弟是「语义互斥」的事实源，下游落位不得再把它们互相合并/去重——只与画布上已有的旧簇判重。
export async function placeCandidateCluster(
  messageId: string, candidateId: string, ctx: PlaceContext, siblingIds?: Set<string>, opts?: PlaceOptions,
): Promise<PlaceResult> {
  const { bookId, canvasScope, patchUndo } = ctx;
  const dedupOnly = opts?.dedupOnly ?? false;
  const skipReload = opts?.skipReload ?? false;
  const reload = async () => {
    if (skipReload) return;
    if (canvasScope) await useCanvasStore.getState().loadScope(canvasScope);
    else await useCanvasStore.getState().loadCanvas(bookId);
  };
  // 落岛锚点用镜头（与 regroupIslands / loadIslands 同口径），不能用簇锚——簇恒锚来源书（BEV-229），
  // 项目镜头下按簇锚会建出查不到的书锚岛。
  const scope: CanvasScope = canvasScope ?? { kind: 'book', id: bookId };
  const snapshot = (st: ReturnType<typeof useCanvasStore.getState>, cid: string): ClusterSnapshot => {
    const cluster = st.clusters.find(c => c.id === cid)!;
    const nodes = st.nodes.filter(n => n.clusterId === cid);
    const nodeIds = new Set(nodes.map(n => n.id));
    const hit = (kind: CanvasEdge['sourceKind'], idv: string) =>
      (kind === 'node' && nodeIds.has(idv)) || (kind === 'cluster' && idv === cid);
    const edges = st.edges.filter(e => hit(e.sourceKind, e.sourceNodeId) || hit(e.targetKind, e.targetNodeId));
    return { cluster, nodes, edges };
  };
  const st = useCanvasStore.getState();
  const cand = st.clusters.find(c => c.id === candidateId);
  if (!cand) return { kind: 'none' };
  const candRepr = reprOf(cand, st.nodes);
  // 子簇的所属岛随顶层祖先（island_id 只落在顶层簇），召回/精判都用这个"有效岛"。
  const effectiveIslandId = (c: (typeof st.clusters)[number]): string | null => {
    let cur = c;
    const seen = new Set<string>();
    while (cur.parentClusterId && !seen.has(cur.id)) {
      seen.add(cur.id);
      const parent = st.clusters.find(p => p.id === cur.parentClusterId);
      if (!parent) break;
      cur = parent;
    }
    return cur.islandId;
  };
  const parentTitleOf = (c: (typeof st.clusters)[number]): string | null =>
    c.parentClusterId ? (st.clusters.find(p => p.id === c.parentClusterId)?.title ?? null) : null;
  const embedSrcOf = (c: (typeof st.clusters)[number]): ClusterEmbedSource => ({
    id: c.id, title: c.title, nodeLabels: reprOf(c, st.nodes).nodeLabels, parentTitle: parentTitleOf(c),
  });

  // 候选向量落库（fire-and-forget）：供后续新簇召回；失败由懒回填兜底。
  const candSrc = embedSrcOf(cand);
  void embedAndStoreCluster(candSrc);

  // 池 = 本范围其它簇（含子簇——子簇也可作落位目标，BEV-295）；岛清单供 prompt 分组 + 落位引用。
  // 排除同批兄弟簇：它们由提取层按话题切分而来、彼此语义互斥，不参与本簇的合并/去重判定。
  const fullPool: PlacementCluster[] = st.clusters
    .filter(c => c.id !== candidateId && !siblingIds?.has(c.id))
    .map(c => ({ repr: reprOf(c, st.nodes), islandId: effectiveIslandId(c) }));
  const islands: PlacementIsland[] = st.islands.map(i => ({ id: i.id, title: i.title }));

  // 两阶段「召回 → 精判」（BEV-295）：向量召回 Top-K 缩池；最高相似度过低 → 短路 independent；
  // 召回不可用（无 key / 失败）→ 退回全量精判，行为同旧版。
  let verdict: PlacementVerdict | null = null;
  let pool = fullPool;
  const hits = await recallSimilarClusters(
    clusterEmbedText(candSrc),
    fullPool.map(c => {
      const orig = st.clusters.find(x => x.id === c.repr.id)!;
      return embedSrcOf(orig);
    }),
  );
  if (hits !== null) {
    if (hits.length === 0 || hits[0].score < RECALL_MIN_SIM) {
      if (dedupOnly) {
        console.log(`%c[落位]%c dedupOnly：召回最高相似度 ${hits[0]?.score.toFixed(3) ?? '无'} < ${RECALL_MIN_SIM} → no-op`,
          'color:#0a7;font-weight:bold', 'color:inherit');
        return { kind: 'none' };
      }
      console.log(`%c[落位]%c 召回最高相似度 ${hits[0]?.score.toFixed(3) ?? '无'} < ${RECALL_MIN_SIM} → 短路 independent`,
        'color:#0a7;font-weight:bold', 'color:inherit');
      verdict = SAFE_INDEPENDENT;
    } else {
      const keep = new Set(hits.map(h => h.id));
      pool = fullPool.filter(c => keep.has(c.repr.id));
      console.log(`[落位] 召回缩池：${fullPool.length} → ${pool.length}（top=${hits[0].score.toFixed(3)}）`);
    }
  } else if (dedupOnly) {
    // dedupOnly 不做全池 LLM 兜底（单条路径才兜底）：召回不可用就当没有可判定的重复。
    console.log('%c[落位]%c dedupOnly：召回不可用 → no-op（不做全池兜底）', 'color:#0a7;font-weight:bold', 'color:inherit');
    return { kind: 'none' };
  }
  verdict = verdict ?? await placeCluster(candRepr, pool, islands, opts?.mode ?? 'card');

  // BEV-298 P1 竞态修复：判定跨一次慢速 AI 调用（数秒），期间用户可能已「撤销此次」
  // 删掉候选簇。落位动作前用最新 store 复核：候选消失即整体放弃，避免对已删簇
  // 建岛（留孤儿空岛）/ 并入（复活已撤销内容）。动作阶段一律用复核后的最新快照
  // fresh（判定期间用户对目标簇的编辑也以最新为准），判定前的 st 只用于选池。
  const fresh = useCanvasStore.getState();
  const candNow = fresh.clusters.find(c => c.id === candidateId);
  if (!candNow) return { kind: 'none' };

  if (verdict.kind === 'independent') {
    if (dedupOnly) {
      // 分岛交给随后的 regroupIslands 统一处理，这里不建岛（regroup 会立刻推翻）。
      return { kind: 'independent' };
    }
    // 全新话题 → 独立成新岛（簇标题兜底名）；记 createdIslandId 供撤销清理空岛。静默（与旧 independent 一致）。
    const isl = await createIslandForCluster(scope, candNow.id, candNow.title?.trim() || '未命名');
    console.log(`%c[落位编排]%c independent → 新建岛「${isl.title}」`, 'color:#a60;font-weight:bold', 'color:inherit');
    await reload();
    patchUndo(candidateId, messageId, { createdIslandId: isl.id });
    return { kind: 'independent' };
  }

  if (verdict.kind === 'parallel') {
    if (dedupOnly) {
      // 只有目标岛是保留岛（用户 pin/改名，regroup 不会动它）时才值得进岛——
      // 这是新卡进保留岛的唯一路径；非保留岛的分组交给随后的 regroup，提前进岛会被推翻。
      const targetIsland = fresh.islands.find(i => i.id === verdict.islandId);
      if (!targetIsland?.positionLocked && !targetIsland?.titleLocked) {
        return { kind: 'parallel' };
      }
    }
    await assignClusterToIsland(candidateId, verdict.islandId);
    // BEV-295 轴向语义：新并列簇插在判定目标簇（的顶层祖先）正下方——语义最相关的簇物理相邻。
    // 排序键 = 目标与下一兄弟的中值；目标是岛内最后一个 → 目标键 + 1。
    const topAncestorOf = (cid: string): (typeof fresh.clusters)[number] | undefined => {
      let cur = fresh.clusters.find(c => c.id === cid);
      const seen = new Set<string>();
      while (cur?.parentClusterId && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = fresh.clusters.find(p => p.id === cur!.parentClusterId) ?? cur;
        if (seen.has(cur.id)) break;
      }
      return cur;
    };
    const orderKeyOf = (c: (typeof fresh.clusters)[number]) => c.sortKey ?? c.createdAt;
    const targetTop = topAncestorOf(verdict.clusterId);
    if (targetTop) {
      const siblings = fresh.clusters
        .filter(c => c.parentClusterId == null && c.id !== candidateId && c.islandId === verdict.islandId)
        .sort((a, b) => orderKeyOf(a) - orderKeyOf(b) || a.createdAt - b.createdAt);
      const ti = siblings.findIndex(c => c.id === targetTop.id);
      if (ti >= 0) {
        const next = siblings[ti + 1];
        const key = next ? (orderKeyOf(targetTop) + orderKeyOf(next)) / 2 : orderKeyOf(targetTop) + 1;
        await updateClusterSortKey(candidateId, key);
      }
    }
    // 勤升级（T4）：并列兄弟加入 → 把（未锁的）岛名升级为模型给的上位主题；已锁/无名则不动
    const isl = fresh.islands.find(i => i.id === verdict.islandId);
    const upgraded = islandNameUpgrade(isl, verdict.islandName);
    if (upgraded) await setIslandTitleAuto(verdict.islandId, upgraded);
    await reload();
    const islandTitle = (upgraded ?? isl?.title)?.trim() || '该岛';
    console.log(`%c[落位编排]%c parallel → 进岛「${isl?.title ?? ''}」做兄弟${upgraded ? ` · 岛名升级为「${upgraded}」` : ''}`, 'color:#a60;font-weight:bold', 'color:inherit');
    if (!dedupOnly) toast(`已并列进「${islandTitle}」`, { position: 'top-center', description: '可在该回答上方「撤销此次」还原' });
    return { kind: 'parallel' };
  }

  const target = fresh.clusters.find(c => c.id === verdict.clusterId);
  if (!target) return { kind: 'none' };
  const tTitle = target.title?.trim() || '未命名';
  if (verdict.kind === 'child_of') {
    await reparentCluster(candidateId, target.id);
    // BEV-295：子簇默认胶囊态（折叠），点击逐层下钻
    await updateClusterExpanded(candidateId, false);
    // 反挂后向量文本变化（拼上父簇标题），重嵌覆盖
    void embedAndStoreCluster({ ...candSrc, parentTitle: target.title });
    console.log(`%c[落位编排]%c child_of → 「${tTitle}」的子簇`, 'color:#a60;font-weight:bold', 'color:inherit');
    await reload();
    if (!dedupOnly) toast(`已作为「${tTitle}」的子簇`, { position: 'top-center', description: '可在该回答上方「撤销此次」还原' });
    return { kind: 'child_of' };
  } else { // same_as
    const targetBefore = snapshot(fresh, target.id);
    const candidateBefore = snapshot(fresh, candidateId);
    await mergeClusterInto(target, candNow);
    console.log(`%c[落位编排]%c same_as → 并入「${tTitle}」`, 'color:#a60;font-weight:bold', 'color:inherit');
    await reload();
    // 整合重写后目标卡内容已变，用重载后的新内容重嵌覆盖旧向量
    const freshSt = useCanvasStore.getState();
    const freshTarget = freshSt.clusters.find(c => c.id === target.id);
    if (freshTarget) {
      void embedAndStoreCluster({
        id: freshTarget.id,
        title: freshTarget.title,
        nodeLabels: reprOf(freshTarget, freshSt.nodes).nodeLabels,
        parentTitle: freshTarget.parentClusterId
          ? (freshSt.clusters.find(p => p.id === freshTarget.parentClusterId)?.title ?? null)
          : null,
      });
    }
    if (!dedupOnly) {
      patchUndo(candidateId, messageId, { merge: { targetClusterId: target.id, targetBefore, candidateBefore } });
      toast(`已并入「${tTitle}」`, { position: 'top-center', description: '可在该回答上方「撤销此次」还原' });
    }
    return { kind: 'same_as', merge: { targetClusterId: target.id, targetBefore } };
  }
}
