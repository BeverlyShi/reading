/**
 * useCardEditing —— 结论卡/节点的编辑落库 + 新建（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * 编辑（BEV-294/PR6）：就地改文字 / 子卡覆写 / 插删板块 / 改标题结论，origin 记账写进 detail_json。
 * 新建（BEV-153）：createNodeAt 在指定画布坐标落游离论点节点（可连带建线），空态按钮 / 右键菜单 / 把手拖出共用。
 * 另含卡内保存、删节点、确保展开、双击簇标题改名。
 *
 * screenToFlowPosition 取自 useReactFlow，store 写操作内部自取；anchor 与各选择态 setter 由 CanvasInner 传入。
 * 依赖数组在原实现基础上补入经参数传入的稳定 setter（恒稳定 → 行为不变）。
 */
import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useReactFlow } from '@xyflow/react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasCardSelection } from '../CanvasInfoCard';
import type { CanvasCluster, CanvasNode, NodeDetail, NodeSubCard } from '@/services/canvasService';

export function useCardEditing(opts: {
  anchor: { bookId: string | null; projectId: string | null };
  wrapperRef: RefObject<HTMLDivElement | null>;
  paneMenu: { x: number; y: number } | null;
  setPaneMenu: Dispatch<SetStateAction<{ x: number; y: number } | null>>;
  setSelectedNodeId: Dispatch<SetStateAction<string | null>>;
  setSelectedClusterId: Dispatch<SetStateAction<string | null>>;
  setSelectedCard: Dispatch<SetStateAction<CanvasCardSelection | null>>;
  setAutoFocusNodeId: Dispatch<SetStateAction<string | null>>;
  setExpandedIds: Dispatch<SetStateAction<Set<string>>>;
}) {
  const {
    anchor, wrapperRef, paneMenu, setPaneMenu,
    setSelectedNodeId, setSelectedClusterId, setSelectedCard, setAutoFocusNodeId, setExpandedIds,
  } = opts;
  const { screenToFlowPosition } = useReactFlow();
  const addEdge = useCanvasStore(s => s.addEdge);
  const createNoteIsland = useCanvasStore(s => s.createNoteIsland);
  const updateNodeContent = useCanvasStore(s => s.updateNodeContent);
  const removeNode = useCanvasStore(s => s.removeNode);
  const updateClusterTitle = useCanvasStore(s => s.updateClusterTitle);

  // ── BEV-294 / PR6：结论卡编辑模式回调（就地改文字 / 子卡覆写 / 插删板块 / 改标题结论）。
  //    origin 记账：用户改 AI 文字 → 'user-edited'；手加 → 'user'（写进 detail_json，零迁移）。──
  const handleEditSaveText = useCallback((nodeId: string, label: string) => {
    const st = useCanvasStore.getState();
    const n = st.nodes.find(x => x.id === nodeId);
    if (!n) {
      toast.error('节点已被删除，编辑未保存');
      return;
    }
    const base: NodeDetail = n.detail ?? { role: 'point', summary: '', sections: [] };
    st.updateNodeContent(nodeId, label, { ...base, origin: base.origin === 'user' ? 'user' : 'user-edited' })
      .catch(err => {
        console.error('[Canvas] 保存板块文字失败:', err);
        toast.error('卡片内容保存失败');
      });
  }, []);

  const handleEditSaveSubCard = useCallback((nodeId: string, sub: NodeSubCard | null) => {
    const st = useCanvasStore.getState();
    const n = st.nodes.find(x => x.id === nodeId);
    if (!n) {
      toast.error('节点已被删除，编辑未保存');
      return;
    }
    const base: NodeDetail = n.detail ?? { role: 'point', summary: '', sections: [] };
    const detail: NodeDetail = { ...base };
    if (sub) detail.subCard = sub;
    else delete detail.subCard; // 子级删空 → 摘除子卡键，板块退回纯文字行
    st.updateNodeContent(nodeId, n.label, detail)
      .catch(err => {
        console.error('[Canvas] 保存子卡失败:', err);
        toast.error('卡片内容保存失败');
      });
  }, []);

  const handleEditSaveHeadline = useCallback((clusterId: string, headline: string) => {
    useCanvasStore.getState().updateClusterHeadline(clusterId, headline)
      .catch(err => {
        console.error('[Canvas] 保存结论失败:', err);
        toast.error('结论保存失败');
      });
  }, []);
  const handleEditSaveTitle = useCallback((clusterId: string, title: string) => {
    void updateClusterTitle(clusterId, title);
  }, [updateClusterTitle]);

  const handleAddSection = useCallback((clusterId: string, afterNodeId: string | null, label: string) => {
    const st = useCanvasStore.getState();
    const c = st.clusters.find(x => x.id === clusterId);
    if (!c) return;
    const sibs = st.nodes
      .filter(n => n.clusterId === clusterId)
      .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));
    const at = afterNodeId ? sibs.findIndex(n => n.id === afterNodeId) + 1 : sibs.length;
    // 后续板块 orderIndex 顺延（重编为连续序号，容错历史空洞）
    const reorder = sibs.slice(at).map((n, i) => ({ id: n.id, orderIndex: at + 1 + i }));
    const node: CanvasNode = {
      id: crypto.randomUUID(), bookId: c.bookId, projectId: c.projectId, clusterId,
      label, detail: { role: 'point', summary: '', sections: [], origin: 'user' },
      slot: c.archetype === 'chain' ? 'step' : 'point', orderIndex: at,
      nodeSource: 'user', derivedFromNodeId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: Date.now(),
    };
    st.insertCardSection(node, reorder)
      .catch(err => console.error('[Canvas] 插入板块失败:', err));
  }, []);

  // BEV-333 右键新建簇：空簇 CTA「＋ 新建节点」——原地建首个成员节点（orderIndex 0，即卡头）。
  // 统一卡片模型下卡头渲的是簇标题（建簇时已命名），故不进节点命名、不走草稿丢弃——
  // 建成即从空底板实体化为 40px 卡头 pill，内容后续在详情页填。
  const handleAddFirstNode = useCallback((clusterId: string) => {
    const st = useCanvasStore.getState();
    const c = st.clusters.find(x => x.id === clusterId);
    if (!c) return;
    const id = crypto.randomUUID();
    const node: CanvasNode = {
      id, bookId: c.bookId, projectId: c.projectId, clusterId,
      label: '', detail: { role: 'point', summary: '', sections: [], origin: 'user' },
      slot: c.archetype === 'chain' ? 'step' : 'point', orderIndex: 0,
      nodeSource: 'user', derivedFromNodeId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: Date.now(),
    };
    st.insertCardSection(node, [])
      .then(() => { setSelectedNodeId(id); setSelectedClusterId(clusterId); })
      .catch(err => { console.error('[Canvas] 空簇建首节点失败:', err); toast('新建节点失败，请重试'); });
  }, [setSelectedNodeId, setSelectedClusterId]);

  // ── 节点新建（右键 / 把手拖出 / 空态按钮）/ 卡内编辑 / 删除 ──────────────
  // BEV-333 公民统一：「节点」= 单卡簇 + 隐形单簇岛（游离节点退役，与解散产物同构）。
  // 在指定画布坐标落一张笔记卡；opts.fromNodeId 时连带建一条线（把手拖出建点，边仍节点↔节点）。
  // 建好即选中 + 标记 autoFocus，卡头挂载后自动聚焦命名（命名写簇 title）。
  const createNodeAt = useCallback((flowPos: { x: number; y: number }, opts?: { fromNodeId?: string; fromKind?: 'node' | 'cluster'; fromHandle?: string | null; toHandle?: string | null }) => {
    console.error('[白屏排查] 新建节点坐标', JSON.stringify(flowPos));
    const id = crypto.randomUUID();
    const clusterId = crypto.randomUUID();
    const cluster: CanvasCluster = {
      id: clusterId, ...anchor,
      sourceBookId: null, // 用户手建卡无单一来源书
      sourceMessageId: null, sourceQuote: null,
      title: null, headline: null, archetype: 'card', clusterSource: 'user',
      parentClusterId: null, islandId: null, // islandId 由 createNoteIsland 建岛后回填
      positionX: 0, positionY: 0, positionLocked: false,
      createdAt: Date.now(),
    };
    const node: CanvasNode = {
      id, ...anchor, clusterId, label: '',
      detail: { role: 'point', summary: '', sections: [], origin: 'user' },
      slot: 'point', orderIndex: 0,
      nodeSource: 'user',
      derivedFromNodeId: null, // 用户手建卡，非派生副本
      positionX: 0, positionY: 0, positionLocked: false, // 卡位随岛走（岛坐标=落点）
      createdAt: Date.now(),
    };
    createNoteIsland(cluster, node, flowPos)
      .then(async () => {
        if (opts?.fromNodeId) {
          // BEV-213：拖出建点——原节点恒作 source（拉出端），线贴在被抓的那条边（fromHandle）；
          // 新节点作 target，落点锚在朝向来源的那条边（toHandle）。
          const originKind = opts.fromKind ?? 'node';
          await addEdge({
            id: crypto.randomUUID(), ...anchor,
            sourceNodeId: opts.fromNodeId,
            targetNodeId: id,
            sourceKind: originKind,
            targetKind: 'node',
            sourceHandle: opts.fromHandle ?? null,
            targetHandle: opts.toHandle ?? null,
            relationshipLabel: null, relationshipType: null, evidenceQuote: null,
            edgeSource: 'user', createdAt: Date.now(),
          }).catch(err => console.error('[canvas] 建点连线失败:', err));
        }
        setSelectedNodeId(id); setSelectedClusterId(null); setSelectedCard(null);
        setAutoFocusNodeId(id);
      })
      .catch(err => { console.error('[canvas] 新建节点失败:', err); toast('新建节点失败，请重试'); });
    return id;
  }, [anchor, createNoteIsland, addEdge, setSelectedNodeId, setSelectedClusterId, setSelectedCard, setAutoFocusNodeId]);

  // 空态按钮：落到视口中心
  const handleAddNode = useCallback(() => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    const pos = rect
      ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
      : { x: 0, y: 0 };
    createNodeAt(pos);
  }, [screenToFlowPosition, createNodeAt, wrapperRef]);

  // 右键菜单「新建节点」：屏幕坐标 → 画布坐标 → 建点
  const handleCreateFromMenu = useCallback(() => {
    if (!paneMenu) return;
    createNodeAt(screenToFlowPosition({ x: paneMenu.x, y: paneMenu.y }));
    setPaneMenu(null);
  }, [paneMenu, screenToFlowPosition, createNodeAt, setPaneMenu]);

  // 卡内编辑落库：写回整节点 label + detail（node_source 置 user）
  const handleSaveNodeInline = useCallback((id: string, label: string, detail: NodeDetail) => {
    updateNodeContent(id, label, detail).catch(err => {
      console.error('[canvas] 保存节点失败:', err);
      toast('保存失败，请重试');
    });
  }, [updateNodeContent]);

  // 删指定节点（hover 工具条 / 快捷键）
  const handleDeleteNodeById = useCallback((id: string) => {
    setSelectedNodeId(prev => (prev === id ? null : prev));
    removeNode(id).catch(err => {
      console.error('[canvas] 删除节点失败:', err);
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [removeNode, setSelectedNodeId]);

  // 加入第一个积木后确保该节点展开（卡内 onEnsureExpanded）
  const handleEnsureExpanded = useCallback((id: string) => {
    setExpandedIds(prev => { if (prev.has(id)) return prev; const next = new Set(prev); next.add(id); return next; });
  }, [setExpandedIds]);

  // 双击簇标题手改落库（BEV-153 簇主题）
  const handleSaveClusterTitle = useCallback((clusterId: string, title: string) => {
    updateClusterTitle(clusterId, title).catch(err => {
      console.error('[canvas] 保存簇标题失败:', err);
      toast('保存失败，请重试');
    });
  }, [updateClusterTitle]);

  return {
    handleEditSaveText, handleEditSaveSubCard, handleEditSaveHeadline, handleEditSaveTitle, handleAddSection,
    handleAddFirstNode,
    createNodeAt, handleAddNode, handleCreateFromMenu,
    handleSaveNodeInline, handleDeleteNodeById, handleEnsureExpanded, handleSaveClusterTitle,
  };
}
