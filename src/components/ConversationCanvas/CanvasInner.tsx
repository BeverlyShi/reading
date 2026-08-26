/**
 * ConversationCanvas — 画布编排组件
 *
 * 画布上有两种公民：写作卡片（WritingCardNode，文档流卡 + `/` 菜单 + 组件库）与模板区域
 * （LayoutRegionNode，布局模板长出来的一块 Frame）。卡片要么自由摆在画布上，要么落在某个
 * 区域的槽位里——落在槽里时它是区域节点的 `parentId` 子节点，位置由模板的 layout 说了算。
 *
 * 本组件负责把两个 store 装配成 React Flow 节点，并接住这些事：双击空白建卡、拖动落库、
 * 框选与删除、槽位露出程度切换。视图控件见 ./CanvasZoomPill。
 *
 * 删除一律不弹二次确认，三个入口（卡头删除按钮 / 区域标题条「删除区域」/ 框选操作条）
 * 全部收在 runDelete 一处，走 services/canvas/batchDelete：连带孤儿、腾空槽位、快照入栈，
 * 误删了按 Ctrl/⌘+Z 原样回来。
 *
 * 拖动松手的裁决（批 3）全在 settleCardDrop 一处：入槽 / 换槽 / 记槽内偏移 / 脱槽四选一，
 * 几何判定是纯函数（services/canvas/slotDrop.ts），这里只负责把「此刻的盒子」喂进去、
 * 把结果写回 store。拖动中一次库也不落、一次 rerender 也不跑。
 */

import {
  useCallback, useEffect, useMemo, useRef, useState,
  type CSSProperties, type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  ReactFlow,
  SelectionMode,
  useReactFlow,
  applyNodeChanges,
  type Edge,
  type Node,
  type NodeChange,
  type OnNodeDrag,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './canvas.css';

import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { useCanvasStyleStore } from '@/stores/canvasStyleStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useCitationJumpStore } from '@/stores/citationJumpStore';
import { scopeKey, type CanvasScope } from '@/services/canvasService';
import { resolveSourceCitation } from '@/services/outline/sourceJump';
import { collectSlotCards, slotOps, type Reveal } from '@/services/canvas/templateEngine';
import { gcOrphanCardMedia } from '@/services/canvas/cardMedia';
import { buildRefIndex, deriveRefEdges, findOrphanCollapsed } from '@/services/canvas/cardRefs';
import { canUndoDelete, clearDeleteUndo, deleteSelection, undoLastDelete } from '@/services/canvas/batchDelete';
import {
  loadPresentationLocks,
  setPresentationLock,
  subscribePresentationChanged,
  type PresentationEntityLocks,
  type PresentationLockAspect,
  type PresentationLockEntityType,
} from '@/services/presentation/locks';
import {
  classifyDrop, hitEmptySlot, sameSlotHit, type DropRegionBox, type SlotHit,
} from '@/services/canvas/slotDrop';
import { Button } from '@/components/ui/button';
import { SquareDashedMousePointer } from 'lucide-react';
import { toast } from 'sonner';
import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import { OrphanCardDialog } from './OrphanCardDialog';
import { CanvasZoomPill } from './CanvasZoomPill';
import { SelectionActionBar } from './SelectionActionBar';
import { StylePreviewBar } from './StylePreviewBar';
import { AssetManagerEntry } from './AssetManagerPanel';
import { AssetReviewEntry } from './AssetReviewPanel';
import { ComponentLibraryEntry } from './ComponentLibraryPanel';
import { TemplateLibraryEntry, TemplateLibraryPanel } from './TemplateLibraryPanel';
import { useReadingPanelCompensation } from './hooks/useReadingPanelCompensation';
import {
  WRITING_CARD_DOT_SIZE, WRITING_CARD_HEIGHT, WRITING_CARD_TITLE_HEIGHT, WRITING_CARD_WIDTH,
  type WritingCardNodeData,
} from './WritingCardNode';
import { regionBoxSize } from './LayoutRegionNode';
import { readCanvasTokens } from './canvasTokens';
import { EDGE_TYPES, NODE_TYPES } from './constants';
import { SLOT_OVERLAY_EMPTY, SlotOverlayContext, type SlotOverlayValue } from './slotOverlay';
import type { ConversationCanvasProps } from './types';

const FIT_VIEW_OPTIONS = { padding: 0.2 };
const PRO_OPTIONS = { hideAttribution: true };
const NO_PRESENTATION_LOCKS = new Map<string, PresentationEntityLocks>();
/** 没有样式覆盖时复用同一个空对象（进节点 style 的展开项，别每轮造新的）。 */
const EMPTY_STYLE_TOKENS: Record<string, string> = {};
/** 弹出卡与源卡之间留的缝：够看出是两张卡，又还连得起来 */
const POPUP_GAP = 24;

/** 卡片的盒子只由露出程度决定（模板不决定卡片大小，只决定放哪）。 */
function cardSizeOf(reveal: Reveal): { w: number; h: number } {
  if (reveal === 'dot') return { w: WRITING_CARD_DOT_SIZE, h: WRITING_CARD_DOT_SIZE };
  return { w: WRITING_CARD_WIDTH, h: reveal === 'title' ? WRITING_CARD_TITLE_HEIGHT : WRITING_CARD_HEIGHT };
}

/** 同上，没选中任何东西时复用同一个空集。 */
const NO_SELECTION: ReadonlySet<string> = new Set<string>();
/** 框选模式下的平移手势：左键让位给画框，中键 / 右键仍可平移（空格键平移是 RF 自带的）。 */
const PAN_BUTTONS: number[] = [1, 2];

const sameIdSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every(id => b.has(id));

/** 选中态挂在节点对象上（RF 据此加 .selected 类）；没选中就原样返回，不动身份。 */
const withSelection = (nodes: Node[], ids: ReadonlySet<string>): Node[] =>
  (ids.size === 0 ? nodes : nodes.map(n => (ids.has(n.id) ? { ...n, selected: true } : n)));

/** 「1 张卡片、2 个区域」：数量为 0 的那一半不出现（删除 / 撤销的提示语共用）。 */
const countLabel = (cards: number, regions: number): string => [
  ...(cards > 0 ? [`${cards} 张卡片`] : []),
  ...(regions > 0 ? [`${regions} 个区域`] : []),
].join('、');

/** 焦点在输入框 / 卡片正文里：快捷键一律放行，让编辑器自己的撤销先管。 */
const isEditingTarget = (target: EventTarget | null): boolean => {
  const el = target as HTMLElement | null;
  return !!el?.closest?.('input, textarea, [contenteditable="true"], [contenteditable=""]');
};

/** 一张卡此刻落在哪个槽位里：位置（相对区域）与露出程度都由模板的这一轮渲染决定。 */
interface SlotCardSpot {
  regionId: string;
  slotId: string;
  x: number;
  y: number;
  reveal: Reveal;
}

export function CanvasInner({ scope: scopeProp, readingPanelWidth = 0 }: ConversationCanvasProps) {
  const cards = useCanvasCardStore(s => s.cards);
  const loadedScopeKey = useCanvasCardStore(s => s.loadedScopeKey);
  const loadCards = useCanvasCardStore(s => s.loadCards);
  const addCardAt = useCanvasCardStore(s => s.addCardAt);
  const moveCard = useCanvasCardStore(s => s.moveCard);
  const removeCard = useCanvasCardStore(s => s.removeCard);
  const setCardCollapsed = useCanvasCardStore(s => s.setCardCollapsed);
  const refPopup = useCanvasCardStore(s => s.refPopup);
  const popRefPopup = useCanvasCardStore(s => s.popRefPopup);
  const closeRefPopup = useCanvasCardStore(s => s.closeRefPopup);
  const regions = useCanvasRegionStore(s => s.regions);
  const loadRegions = useCanvasRegionStore(s => s.loadRegions);
  const moveRegion = useCanvasRegionStore(s => s.moveRegion);
  const setSlots = useCanvasRegionStore(s => s.setSlots);
  const rerenderRegion = useCanvasRegionStore(s => s.rerender);
  const {
    fitView, zoomIn, zoomOut, screenToFlowPosition, flowToScreenPosition, setCenter, getZoom,
  } = useReactFlow();

  // 用 primitives 做 memo 依赖，避免父层 inline scope 对象每帧换身份触发重载
  const scopeKind = scopeProp.kind;
  const scopeId = scopeProp.id;
  const scope = useMemo<CanvasScope>(() => ({ kind: scopeKind, id: scopeId }), [scopeKind, scopeId]);

  // 待处理的孤儿卡（收起了又没人引用）：逐个弹窗问「放回画布还是一并删除」
  const [orphanQueue, setOrphanQueue] = useState<string[]>([]);
  // 框选开关：开着时左键拖拽即画框（平移让给中 / 右键），关着时按住 Shift 拖拽也能画框
  const [boxSelectMode, setBoxSelectMode] = useState(false);
  // 此刻被框住的节点 id（`card:xx` / `region:xx`）——选中态的事实源在这儿，不在 RF 内部
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(NO_SELECTION);
  // 标题条「编辑代码」打开的模板库面板（编辑区域模式），面板开关归画布持有
  const [editRegionId, setEditRegionId] = useState<string | null>(null);
  const [presentationLockState, setPresentationLockState] = useState<{
    scopeKey: string | null;
    values: Map<string, PresentationEntityLocks>;
  }>({ scopeKey: null, values: NO_PRESENTATION_LOCKS });
  const lockLoadSeq = useRef(0);
  const currentScopeKey = scopeKey(scope);
  const presentationLocks = presentationLockState.scopeKey === currentScopeKey
    ? presentationLockState.values : NO_PRESENTATION_LOCKS;

  const reloadPresentationLocks = useCallback(async () => {
    const seq = ++lockLoadSeq.current;
    if (scope.kind !== 'project') {
      setPresentationLockState({ scopeKey: scopeKey(scope), values: NO_PRESENTATION_LOCKS });
      return;
    }
    const rows = await loadPresentationLocks(scope);
    if (seq !== lockLoadSeq.current) return;
    setPresentationLockState({
      scopeKey: scopeKey(scope),
      values: new Map(rows.map(row => [`${row.entityType}:${row.entityId}`, row])),
    });
  }, [scope]);

  useEffect(() => {
    setPresentationLockState({ scopeKey: null, values: NO_PRESENTATION_LOCKS });
    void reloadPresentationLocks().catch(() => {
      if (scope.kind === 'project') toast.error('读取 AI 呈现锁失败');
    });
    const unsubscribe = subscribePresentationChanged(detail => {
      if (scope.kind === 'project' && detail.projectId === scope.id) {
        void reloadPresentationLocks().catch(() => toast.error('刷新 AI 呈现锁失败'));
      }
    });
    return () => {
      lockLoadSeq.current += 1;
      unsubscribe();
    };
  }, [scope, reloadPresentationLocks]);

  // 样式预设（画布资产 V2.1 · 批 3）：库里存的是引用，token 得现解析一次。装载时解一遍，
  // present_outline 应用完再解一遍——解完还要把区域重渲一次，皮肤 iframe 的 :root 才跟着换。
  const reloadCanvasStyles = useCallback(async () => {
    await useCanvasStyleStore.getState().loadStyles(scope);
    const regionStore = useCanvasRegionStore.getState();
    if (regionStore.loadedScopeKey !== scopeKey(scope)) return;
    await Promise.all(regionStore.regions.map(region => regionStore.rerender(region.id)));
  }, [scope]);

  useEffect(() => {
    useCanvasStyleStore.getState().reset();
    void reloadCanvasStyles().catch(() => undefined);
    return subscribePresentationChanged(detail => {
      if (scope.kind === 'project' && detail.projectId === scope.id) {
        void reloadCanvasStyles().catch(() => undefined);
      }
    });
  }, [scope, reloadCanvasStyles]);

  const canvasStyleTokens = useCanvasStyleStore(s => s.canvas);
  const regionStyleTokens = useCanvasStyleStore(s => s.regions);
  const styleSignature = useCanvasStyleStore(s => s.signature);
  const stylePreview = useCanvasStyleStore(s => s.preview);

  // 容器上的内联变量 = 画布级预设 ⊕ 预览覆盖（批 4）。区域级那层写在各自节点上，
  // 靠 DOM 级联天然压过这里——预览不该顶掉用户特意给某块区域设的覆盖。
  const containerStyleTokens = useMemo(
    () => ({ ...canvasStyleTokens, ...stylePreview?.tokens }),
    [canvasStyleTokens, stylePreview],
  );

  // 退出预览：清掉内存里的覆盖，皮肤 iframe 得重拼一次 srcdoc 才跟着恢复
  const handleExitStylePreview = useCallback(() => {
    useCanvasStyleStore.getState().clearPreview();
    const regionStore = useCanvasRegionStore.getState();
    if (regionStore.loadedScopeKey !== scopeKey(scope)) return;
    void Promise.all(regionStore.regions.map(region => regionStore.rerender(region.id)))
      .catch(() => undefined);
  }, [scope]);

  const handlePresentationLockChange = useCallback(async (
    entityType: PresentationLockEntityType,
    entityId: string,
    aspect: PresentationLockAspect,
    expected: boolean,
    locked: boolean,
  ) => {
    try {
      await setPresentationLock({ scope, entityType, entityId, aspect, expectedLocked: expected, locked });
    } catch {
      await reloadPresentationLocks().catch(() => undefined);
      toast.error('锁状态已变化，请重试');
    }
  }, [scope, reloadPresentationLocks]);

  // 容器同时给两处用：拖动标记类走 ref，ResizeObserver 走 state（空画布→建第一张卡时
  // 容器才挂上，必须让观察者重新接一次）。
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [wrapperElement, setWrapperElement] = useState<HTMLDivElement | null>(null);
  const bindWrapperRef = useCallback((element: HTMLDivElement | null) => {
    wrapperRef.current = element;
    setWrapperElement(element);
  }, []);
  useReadingPanelCompensation(wrapperElement, readingPanelWidth);

  // 皮肤文档是独立文档，继承不到应用的 :root——区域 store 渲染时要拿宿主的 --canvas-* 值，
  // 但 store 自己不碰 DOM，取值函数由画布装进去。
  useEffect(() => {
    useCanvasRegionStore.getState().setTokensProvider(readCanvasTokens);
  }, []);

  // 卡整张删掉会留下媒体登记的孤儿行（删卡不经过卡片自己的 GC），画布挂载时扫一次
  useEffect(() => { void gcOrphanCardMedia().catch(() => {}); }, []);

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖别处已 load
  useEffect(() => {
    void loadCards(scope);
    void loadRegions(scope);
  }, [scope, loadCards, loadRegions]);

  // 卡片 → 它所在的槽位。折叠子树里的卡拿不到 placement，这一轮就不上屏（同 demo 口径）。
  const slotCards = useMemo(() => {
    const map = new Map<string, SlotCardSpot>();
    regions.forEach(region => {
      const render = region.render;
      if (!render) return;
      const flatById = new Map(render.flat.map(f => [f.id, f]));
      collectSlotCards(region.slots).forEach(({ slotId, cardId }) => {
        const placement = render.placements.find(p => p.slotId === slotId);
        const flat = flatById.get(slotId);
        if (!placement || !flat) return;
        const offset = slotOps.findSlot(region.slots, slotId)?.offset;
        map.set(cardId, {
          regionId: region.id,
          slotId,
          x: placement.x + (offset?.dx ?? 0),
          y: placement.y + (offset?.dy ?? 0),
          reveal: flat.reveal,
        });
      });
    });
    return map;
  }, [regions]);
  // 回调里要读「此刻」的归属，不能吃 useCallback 闭包里的旧值
  const slotCardsRef = useRef(slotCards);
  slotCardsRef.current = slotCards;

  // 落点裁决只认盒子：区域的绝对位置 + 外框尺寸（含图例栏，用户眼里那才是「区域边界」）
  // + 这一轮 layout 摆出来的槽位框。
  const dropRegions = useMemo<DropRegionBox[]>(() => regions.flatMap(region => {
    const render = region.render;
    if (!render) return [];
    const box = regionBoxSize(render.size, render.manifest.hasSecondary);
    return [{
      regionId: region.id,
      x: region.x,
      y: region.y,
      w: box.w,
      h: box.h,
      slots: render.placements.map(p => ({
        slotId: p.slotId,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        filled: !!slotOps.findSlot(region.slots, p.slotId)?.cardId,
      })),
    }];
  }), [regions]);
  const dropRegionsRef = useRef(dropRegions);
  dropRegionsRef.current = dropRegions;

  // 拖动落点高亮 / 槽内卡 hover：都是此刻态，走 context 直达区域节点，不碰 RF 节点对象
  // （拖动期间 liveNodes 停止同步，改 data 根本送不进画布）。
  const [slotOverlay, setSlotOverlay] = useState<SlotOverlayValue>(SLOT_OVERLAY_EMPTY);
  const dropHitRef = useRef<SlotHit | null>(null);

  /**
   * 删掉这一批。画布上所有删除入口（卡头的删除按钮、区域标题条的「删除区域」、框选操作条）
   * 都收在这一条路上：一律不弹二次确认，兜底的是 Ctrl/⌘+Z 撤销（见 services/canvas/batchDelete）。
   * 单删也走批量那条路，于是槽位腾空、孤儿连带、撤销快照三件事不必各写一遍。
   */
  const runDelete = useCallback((cardIds: string[], regionIds: string[]) => {
    if (cardIds.length === 0 && regionIds.length === 0) return;
    void deleteSelection({ cardIds, regionIds }).then(snapshot => {
      if (!snapshot) return;
      toast.success(`已删除${countLabel(snapshot.cards.length, snapshot.regions.length)}，Ctrl/⌘+Z 可撤销`);
    });
  }, []);

  const handleRequestDeleteCard = useCallback((cardId: string) => runDelete([cardId], []), [runDelete]);
  const handleRequestDeleteRegion = useCallback((regionId: string) => runDelete([], [regionId]), [runDelete]);
  const handleEditRegionCode = useCallback((regionId: string) => setEditRegionId(regionId), []);

  /** 槽内卡片报进出：指针停在哪张卡上，就只给那张卡所在的槽位显示工具条。 */
  const handleCardHover = useCallback((cardId: string, hovering: boolean) => {
    const spot = hovering ? slotCardsRef.current.get(cardId) : undefined;
    const next = spot ? { regionId: spot.regionId, slotId: spot.slotId } : null;
    setSlotOverlay(o => (sameSlotHit(o.hover, next) ? o : { ...o, hover: next }));
  }, []);

  /** 卡片自己请求换露出程度（点圆点 / 点收起的卡头）：写回槽位的 reveal，重跑一次 layout。 */
  const handleRequestReveal = useCallback((cardId: string, reveal: Reveal) => {
    const spot = slotCardsRef.current.get(cardId);
    if (!spot) return;
    const region = useCanvasRegionStore.getState().regions.find(r => r.id === spot.regionId);
    if (!region) return;
    void setSlots(region.id, slotOps.setReveal(region.slots, spot.slotId, reveal));
  }, [setSlots]);

  /**
   * 点了一条材料的出处：翻成一条 Citation 走对话那条现成链路（打开原书 + 跳到那一句并高亮）。
   * chunk 没了（书删了 / 索引重建过）就当面说一句，不跳——静默失败会让人以为是点歪了。
   */
  const handleSourceRefClick = useCallback((chunkId: string) => {
    void (async () => {
      const citation = await resolveSourceCitation(chunkId).catch(() => null);
      if (!citation) {
        toast.error('出处已失效：这条材料指向的原文找不到了');
        return;
      }
      // 页面注册的那个处理器一并管「召回阅读面板」；没注册（画布被单独用在别处）只发跳转信号
      const jump = useAgentShellStore.getState().citationJump;
      if (jump) jump(citation);
      else useCitationJumpStore.getState().requestCitationJump(citation);
    })();
  }, []);

  // ── 卡片引用（卡片引用与关联卡 · 批 3）────────────────────────────────────────
  // 谁被谁引用：连线、「收起」入口、孤儿判定共用同一份反向索引（按 docJson 字符串缓存，
  // 打字落库不会把全画布的文档重扫一遍）。
  const refIndex = useMemo(() => buildRefIndex(cards), [cards]);

  /** 一张卡此刻的绝对盒子（槽内卡的 position 相对区域，得先加回区域原点）；卡不在画布上 → null。 */
  const cardAbsBox = useCallback((cardId: string): { x: number; y: number; w: number; h: number } | null => {
    const spot = slotCardsRef.current.get(cardId);
    if (spot) {
      const region = useCanvasRegionStore.getState().regions.find(r => r.id === spot.regionId);
      const size = cardSizeOf(spot.reveal);
      return { x: spot.x + (region?.x ?? 0), y: spot.y + (region?.y ?? 0), w: size.w, h: size.h };
    }
    const card = useCanvasCardStore.getState().cards.find(c => c.id === cardId);
    if (!card) return null;
    const size = cardSizeOf('full');
    return { x: card.x, y: card.y, w: size.w, h: size.h };
  }, []);

  /**
   * 弹出 / 放回画布落在源卡的哪一侧：右边放不下一整张卡就往左。两处共用（点引用弹出、
   * 取消关联后把收起卡放回画布），别各算各的。
   */
  const sideBesideCard = useCallback((src: { x: number; y: number; w: number }): 'right' | 'left' => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    const rightEdge = flowToScreenPosition({ x: src.x + src.w + POPUP_GAP + WRITING_CARD_WIDTH, y: src.y });
    return rect && rightEdge.x > rect.right ? 'left' : 'right';
  }, [flowToScreenPosition]);

  /** 源卡侧边那个落点：纵向对齐源卡顶边，横向留一条 POPUP_GAP 的缝。 */
  const spotBesideCard = useCallback((
    src: { x: number; y: number; w: number }, side: 'right' | 'left',
  ) => ({
    x: side === 'right' ? src.x + src.w + POPUP_GAP : src.x - WRITING_CARD_WIDTH - POPUP_GAP,
    y: src.y,
  }), []);

  /**
   * 点了一处引用。两条路，取决于目标卡此刻在不在画布上：
   *   在画布上 → 不弹第二张（同一张卡不该同时有两个身体），平移过去并闪一下描边；
   *   收起了   → 在源卡侧边弹出一张临时卡。在弹出卡里点引用是「原地换一张」（可 ← 返回）。
   * 左右朝向按「右边还放不放得下一整张卡」现算：放不下就往左弹。
   */
  const handleRefClick = useCallback((targetCardId: string, sourceCardId: string) => {
    const store = useCanvasCardStore.getState();
    const target = store.cards.find(c => c.id === targetCardId);
    if (!target) return;
    if (!target.collapsed) {
      const box = cardAbsBox(targetCardId);
      if (box) setCenter(box.x + box.w / 2, box.y + box.h / 2, { zoom: getZoom(), duration: 400 });
      store.setFlashCardId(targetCardId);
      return;
    }
    const open = store.refPopup;
    if (open && open.cardId === sourceCardId) {
      store.replaceRefPopup(targetCardId);
      return;
    }
    const src = cardAbsBox(sourceCardId);
    if (!src) return;
    store.openRefPopup({ cardId: targetCardId, sourceCardId, side: sideBesideCard(src) });
  }, [cardAbsBox, setCenter, getZoom, sideBesideCard]);

  /**
   * 悬停浮条上点了「取消关联」（批 4）。卡片那边已经把 mark 去掉并落过库，这里只管善后：
   * 目标卡是收起的、且这条正是最后一个来自他卡的入口 → 当场放回源卡侧边（不然它就凭空
   * 消失了）；本来就在画布上的，取消关联只是少一根线。这条路径不再走孤儿确认框——放回
   * 已经当场做了，findOrphanCollapsed 也就扫不到它。
   */
  const handleUnlinkRef = useCallback((targetCardId: string, sourceCardId: string) => {
    const store = useCanvasCardStore.getState();
    const open = store.refPopup;
    const popupAt = popupSpotRef.current;
    // 拆的正是此刻弹出的那张：先收起弹出卡，别让它悬在画布上没有来路
    if (open?.cardId === targetCardId) closeRefPopup();
    const target = store.cards.find(c => c.id === targetCardId);
    if (!target) return;
    const sources = buildRefIndex(store.cards).get(targetCardId);
    const stillLinked = !!sources && [...sources].some(id => id !== targetCardId);
    if (!target.collapsed || stillLinked) {
      toast.success('已取消关联');
      return;
    }
    // 源卡自己就是此刻这张弹出卡时它没有画布节点，位置只能按弹出落点算（库里那份 x/y 是旧的）
    const src = open?.cardId === sourceCardId && popupAt
      ? { x: popupAt.x, y: popupAt.y, w: WRITING_CARD_WIDTH }
      : cardAbsBox(sourceCardId);
    const pos = src ? spotBesideCard(src, sideBesideCard(src)) : undefined;
    void setCardCollapsed(targetCardId, false, pos);
    toast.success('已取消关联，卡片已放回画布');
  }, [cardAbsBox, sideBesideCard, spotBesideCard, setCardCollapsed, closeRefPopup]);

  /** 收起一张卡：它在槽里的话先脱槽——槽位留着一张看不见的卡，模板那边就永远排不进新卡了。 */
  const handleRequestCollapse = useCallback((cardId: string) => {
    const spot = slotCardsRef.current.get(cardId);
    if (spot) {
      const region = useCanvasRegionStore.getState().regions.find(r => r.id === spot.regionId);
      if (region) void setSlots(region.id, slotOps.setCard(region.slots, spot.slotId, null));
    }
    void setCardCollapsed(cardId, true);
  }, [setSlots, setCardCollapsed]);

  // 弹出卡的落点：源卡侧边 24px、纵向对齐源卡顶边。换卡（replaceRefPopup）时源卡不变，
  // 所以整条引用链上的弹出卡都停在同一个位置，读起来像翻页而不是满画布乱跳。
  const popupSpot = useMemo(() => {
    if (!refPopup) return null;
    const target = cards.find(c => c.id === refPopup.cardId);
    if (!target || !target.collapsed) return null;
    const src = cardAbsBox(refPopup.sourceCardId);
    if (!src) return null;
    return spotBesideCard(src, refPopup.side);
    // regions 是 cardAbsBox 隔着 getState 读的那份：区域一挪，槽里那张源卡的绝对坐标就变了
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 落点得跟着区域一起重算
  }, [refPopup, cards, regions, cardAbsBox, spotBesideCard]);
  // 「钉到画布」要的是此刻这个落点，不能吃 useCallback 闭包里的旧值
  const popupSpotRef = useRef(popupSpot);
  popupSpotRef.current = popupSpot;

  /** 钉到画布：弹出位置本来就在自由画布坐标系里，原地落位即可（不进任何区域）。 */
  const handlePopupPin = useCallback(() => {
    const open = useCanvasCardStore.getState().refPopup;
    const pos = popupSpotRef.current;
    if (!open || !pos) return;
    void setCardCollapsed(open.cardId, false, pos);
    closeRefPopup();
  }, [setCardCollapsed, closeRefPopup]);

  // 点弹出卡之外的地方就收起它（同卡片退编辑态的手法：pointerdown 捕获阶段，click 太晚一拍）。
  // 四处放行：引用文字本身（再点同一处由 store 的 toggle 关）、悬停浮条、选区工具条、任何 Dialog。
  useEffect(() => {
    if (!refPopup) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(
        '[data-card-popup], [data-card-ref], [data-card-ref-tip], [data-card-ref-toolbar], [role=dialog]',
      )) return;
      closeRefPopup();
    };
    document.addEventListener('pointerdown', onDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onDown, { capture: true });
  }, [refPopup, closeRefPopup]);

  // 孤儿卡的落点兜底：孤儿正好是此刻弹出的那张时，「放回画布」就落在它此刻显示的位置
  const orphanRestoreRef = useRef<{ id: string; pos: { x: number; y: number } } | null>(null);

  /** 有卡成了孤儿就排队问一句。弹出的那张正好成了孤儿 → 先关弹出，别让对话框背后压着同一张卡。 */
  const queueOrphans = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const open = useCanvasCardStore.getState().refPopup;
    orphanRestoreRef.current = open && ids.includes(open.cardId) && popupSpotRef.current
      ? { id: open.cardId, pos: popupSpotRef.current }
      : null;
    if (open && ids.includes(open.cardId)) closeRefPopup();
    setOrphanQueue(ids);
  }, [closeRefPopup]);

  // 孤儿判定跟的是「退出编辑态并存过盘」这一刻，不是每 800 毫秒那次防抖：引用是打字打出来的，
  // 打到一半跳个弹窗就把人的输入打断了。
  const handleAfterEditExit = useCallback(() => {
    queueOrphans(findOrphanCollapsed(useCanvasCardStore.getState().cards));
  }, [queueOrphans]);

  // 位置没变就复用上一轮的节点对象：打字每 800ms 落一次库，cards 数组随之换身份——不缓存的话
  // 每次都造出新节点对象，xyflow 会清掉全画布的测量值反复重测，卡片自己也会跟着白重渲一遍。
  const cardNodeCacheRef = useRef(new Map<string, Node>());
  const regionNodeCacheRef = useRef(new Map<string, Node>());
  const popupNodeCacheRef = useRef<{ sig: string; node: Node } | null>(null);
  const rfNodes = useMemo<Node[]>(() => {
    // 区域级样式覆盖写成节点上的内联 CSS 变量。React Flow 的节点 DOM 是平铺的（槽内卡片不
    // 嵌在区域节点里），所以「区域里的卡片」这层级联得由这里逐张卡片写上去，卡内的内容块
    // 才继承得到；画布级那层写在最外层容器上，走真正的 DOM 级联。
    const regionVars = (regionId?: string | null): Record<string, string> =>
      (regionId ? regionStyleTokens.get(regionId) : undefined) ?? EMPTY_STYLE_TOKENS;

    // 区域父节点。data 里只放 regionId：区域的事实源在 store，节点对象只是个壳。
    const nextRegions = new Map<string, Node>();
    const regionNodes = regions.map(region => {
      const locks = presentationLocks.get(`region:${region.id}`);
      const box = regionBoxSize(region.render?.size, !!region.render?.manifest.hasSecondary);
      const hit = regionNodeCacheRef.current.get(region.id);
      const style = hit?.style as { width?: number; height?: number } | undefined;
      if (hit && hit.position.x === region.x && hit.position.y === region.y
        && style?.width === box.w && style?.height === box.h
        && (hit.data as import('./LayoutRegionNode').LayoutRegionNodeData).styleSignature === styleSignature
        && (hit.data as import('./LayoutRegionNode').LayoutRegionNodeData).presentationLocks?.layout === locks?.layout
        && (hit.data as import('./LayoutRegionNode').LayoutRegionNodeData).presentationLocks?.presentation === locks?.presentation) {
        nextRegions.set(region.id, hit);
        return hit;
      }
      const node: Node = {
        id: `region:${region.id}`,
        type: 'layoutRegion',
        position: { x: region.x, y: region.y },
        // 只有标题条能拖：区域体上还盖着槽位框与卡片，整块都可拖会把点击全吃掉
        dragHandle: '.tpl-region-head',
        data: {
          regionId: region.id,
          styleSignature,
          onRequestDelete: handleRequestDeleteRegion,
          onEditCode: handleEditRegionCode,
          ...(locks ? {
            presentationLocks: { layout: locks.layout, presentation: locks.presentation },
            onPresentationLockChange: (
              id: string, aspect: PresentationLockAspect, expected: boolean, locked: boolean,
            ) => handlePresentationLockChange('region', id, aspect, expected, locked),
          } : {}),
        },
        // 可被框选（点 / 拖不会选中，见 onNodesChange 那道闸）
        selectable: true,
        connectable: false,
        style: { width: box.w, height: box.h, ...regionVars(region.id) },
        initialWidth: box.w,
        initialHeight: box.h,
        // 手动分层（见 zIndexMode="manual"）：区域在卡片底下
        zIndex: 1,
      };
      nextRegions.set(region.id, node);
      return node;
    });
    regionNodeCacheRef.current = nextRegions;

    // 写作卡片。data 里只放 cardId、露出程度与回调：正文与标题的事实源在卡片自己的编辑器里
    // （见 WritingCardNode），塞进 data 会让每次防抖落库都把内容灌回编辑器、光标跳回开头。
    // 收起的卡（collapsed）没有节点——它只能从引用处弹出来。
    const nextCards = new Map<string, Node>();
    const cardNodes = cards.filter(card => !card.collapsed).map(card => {
      const locks = presentationLocks.get(`card:${card.id}`);
      const spot = slotCards.get(card.id);
      const reveal: Reveal = spot?.reveal ?? 'full';
      const parentId = spot ? `region:${spot.regionId}` : undefined;
      const x = spot ? spot.x : card.x;
      const y = spot ? spot.y : card.y;
      const { w: width, h: height } = cardSizeOf(reveal);
      // 有别的卡引用它才给「收起」入口：没有入引用，收起了就再也点不开
      const sources = refIndex.get(card.id);
      const collapsible = !!sources && [...sources].some(id => id !== card.id);
      const hit = cardNodeCacheRef.current.get(card.id);
      if (hit && hit.position.x === x && hit.position.y === y && hit.parentId === parentId
        && (hit.data as WritingCardNodeData).styleSignature === styleSignature
        && (hit.data as WritingCardNodeData).reveal === (spot ? reveal : undefined)
        && (hit.data as WritingCardNodeData).collapsible === collapsible
        && (hit.data as WritingCardNodeData).presentationLocks?.layout === locks?.layout
        && (hit.data as WritingCardNodeData).presentationLocks?.presentation === locks?.presentation) {
        nextCards.set(card.id, hit);
        return hit;
      }
      const node: Node = {
        id: `card:${card.id}`,
        type: 'writingCard',
        position: { x, y },
        ...(parentId ? { parentId } : {}),
        // 只有卡头能起拖（批 4）：正文得留给划选文字。缩略形态没有正文可选，整张照旧可拖
        // ——dot 形态根本没有 .writing-card-head，指过去就成了拖不动的卡。
        ...(reveal === 'full' ? { dragHandle: '.writing-card-head' } : {}),
        data: {
          cardId: card.id,
          styleSignature,
          onRequestDelete: handleRequestDeleteCard,
          onRefClick: handleRefClick,
          onUnlinkRef: handleUnlinkRef,
          onSourceRefClick: handleSourceRefClick,
          onAfterEditExit: handleAfterEditExit,
          collapsible,
          onRequestCollapse: handleRequestCollapse,
          ...(locks ? {
            presentationLocks: { layout: locks.layout, presentation: locks.presentation },
            onPresentationLockChange: (
              id: string, aspect: PresentationLockAspect, expected: boolean, locked: boolean,
            ) => handlePresentationLockChange('card', id, aspect, expected, locked),
          } : {}),
          ...(spot
            ? { reveal, inSlot: true, onRequestReveal: handleRequestReveal, onHoverChange: handleCardHover }
            : {}),
        },
        // 卡片是自成一体的写作区：点进去是写字，不是选中它——但框选要能框住（批量删除 · 批 1），
        // 所以 selectable 开着，「点 / 拖不算选中」那道闸在 onNodesChange 里
        selectable: true,
        connectable: false,
        style: { width, height, ...regionVars(spot?.regionId) },
        // 白屏防线：卡片尺寸固定，直接给准值，首帧就有盒子
        initialWidth: width,
        initialHeight: height,
        // 手动分层（见 zIndexMode="manual"）
        zIndex: 3,
      };
      nextCards.set(card.id, node);
      return node;
    });
    cardNodeCacheRef.current = nextCards;

    // 弹出卡：一个临时节点，不落库、不可拖、不进任何区域，盖在所有卡片之上。它一定是张
    // 收起的卡（popupSpot 已经判过），所以不会和上面的 cardNodes 撞 id。同卡片节点一样按
    // 签名复用上一轮的对象——正在弹出的这张多半就是用户正在写的那张，每 800ms 落一次库不该
    // 顺手把它重渲一遍。
    const popupSig = refPopup && popupSpot
      ? `${refPopup.cardId}|${refPopup.side}|${refPopup.stack.length}|${popupSpot.x}|${popupSpot.y}`
      : null;
    let popupNode: Node | null = null;
    if (refPopup && popupSpot && popupSig) {
      const hit = popupNodeCacheRef.current;
      popupNode = hit?.sig === popupSig ? hit.node : {
        id: `card:${refPopup.cardId}`,
        type: 'writingCard',
        position: popupSpot,
        data: {
          cardId: refPopup.cardId,
          onRefClick: handleRefClick,
          onUnlinkRef: handleUnlinkRef,
          onSourceRefClick: handleSourceRefClick,
          onAfterEditExit: handleAfterEditExit,
          popup: {
            side: refPopup.side,
            canBack: refPopup.stack.length > 0,
            onBack: popRefPopup,
            onPin: handlePopupPin,
            onClose: closeRefPopup,
          },
        },
        // 不能三个都关：xyflow 对「不可拖 / 不可选 / 不可连」的节点直接给 pointer-events:none，
        // 卡头的钉 / 关按钮会点穿到画布空白上去。保持 draggable，由卡片根元素整体挂 nodrag 兜住「不给拖」。
        draggable: true,
        selectable: false,
        connectable: false,
        style: { width: WRITING_CARD_WIDTH, height: WRITING_CARD_HEIGHT },
        initialWidth: WRITING_CARD_WIDTH,
        initialHeight: WRITING_CARD_HEIGHT,
        // 手动分层（见 zIndexMode="manual"）：弹出卡压在所有卡片之上
        zIndex: 9,
      };
      popupNodeCacheRef.current = { sig: popupSig, node: popupNode };
    } else {
      popupNodeCacheRef.current = null;
    }

    // 父节点必须排在子节点前面（@xyflow/react 12 的硬要求）
    return [
      ...regionNodes,
      ...cardNodes.filter(n => n.parentId),
      ...cardNodes.filter(n => !n.parentId),
      ...(popupNode ? [popupNode] : []),
    ];
  }, [
    cards, regions, slotCards, refIndex, refPopup, popupSpot,
    handleRequestDeleteCard, handleRequestDeleteRegion, handleRequestReveal,
    handleEditRegionCode, handleCardHover, handleRefClick, handleRequestCollapse,
    handleUnlinkRef, handleAfterEditExit, handleSourceRefClick, handlePopupPin,
    popRefPopup, closeRefPopup, presentationLocks, handlePresentationLockChange,
    regionStyleTokens, styleSignature,
  ]);

  // 引用连线：从卡片正文里的 mark 现算，两端都在画布上才画（收起卡没有节点）。
  // 边不参与选中与聚焦——用户删不掉线，删的只能是引用文字本身。
  const rfEdges = useMemo<Edge[]>(() => deriveRefEdges(cards).map(e => ({
    id: `ref:${e.source}:${e.target}`,
    source: `card:${e.source}`,
    target: `card:${e.target}`,
    type: 'refEdge',
    selectable: false,
    focusable: false,
    // 手动分层：区域（1）之上、卡片（3）之下
    zIndex: 2,
  })), [cards]);

  // 拖动跟手（受控模式必须接 onNodesChange，否则每帧 position change 被 xyflow 静默丢弃，
  // 直到松手落库、rfNodes 重建后才一次性补 300ms 缓动飘过去——详见
  // docs/画布拖岛滞后-根因与跟手修复.md）：本地节点态 liveNodes 是 ReactFlow 的受控源，
  // rfNodes 变化经下方 effect 同步；拖动进行中（draggingRef）暂缓同步，防止落库回流把正被
  // 拖的卡片弹回原位。
  const [liveNodes, setLiveNodes] = useState<Node[]>(() => rfNodes);
  const draggingRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const rfNodesRef = useRef(rfNodes);
  rfNodesRef.current = rfNodes;

  // 框选（画布框选 · 批 1）：选中态的事实源是 selectedIds，rfNodes 重建后照着它重新挂一遍
  // ——不然打字每 800ms 落一次库就会把用户框好的那批选中悄悄清掉。
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  // 框选手势进行中（onSelectionStart → onSelectionEnd）：只有这期间的「选中」才算数
  const boxSelectingRef = useRef(false);

  useEffect(() => {
    if (draggingRef.current) { pendingSyncRef.current = true; return; }
    setLiveNodes(withSelection(rfNodes, selectedIdsRef.current));
  }, [rfNodes]);

  /**
   * 受控模式下 RF 的选中也是走 change 送进来的，于是这里顺手做一道闸：
   * **只认框选手势产生的「选中」**。点一下卡片、拖一下卡片 RF 都会来选中它，可写作卡是个写字的
   * 地方，点进去写字不该冒出一条「已选中 1 张卡片」的操作条。取消选中（点空白、Esc）任何时候都放行。
   */
  const onNodesChange: OnNodesChange = useCallback(changes => {
    const kept = changes.filter(c => c.type !== 'select' || !c.selected || boxSelectingRef.current);
    if (kept.length === 0) return;
    const selects = kept.filter((c): c is Extract<NodeChange, { type: 'select' }> => c.type === 'select');
    if (selects.length > 0) {
      setSelectedIds(prev => {
        const next = new Set(prev);
        selects.forEach(c => { if (c.selected) next.add(c.id); else next.delete(c.id); });
        return sameIdSet(prev, next) ? prev : next;
      });
    }
    setLiveNodes(nds => applyNodeChanges(kept, nds));
  }, []);

  /** 取消选择：自己这份与节点上那份一起清（Esc、点空白、删完之后都走这儿）。 */
  const clearSelection = useCallback(() => {
    setSelectedIds(prev => (prev.size === 0 ? prev : NO_SELECTION));
    setLiveNodes(nds => (nds.some(n => n.selected) ? nds.map(n => (n.selected ? { ...n, selected: false } : n)) : nds));
  }, []);

  const handleSelectionStart = useCallback(() => { boxSelectingRef.current = true; }, []);
  const handleSelectionEnd = useCallback(() => { boxSelectingRef.current = false; }, []);

  // 选中的都是些什么：id 带着 `card:` / `region:` 前缀，这儿一次剥干净
  const selection = useMemo(() => {
    const cardIds: string[] = [];
    const regionIds: string[] = [];
    selectedIds.forEach(id => {
      if (id.startsWith('card:')) cardIds.push(id.slice('card:'.length));
      else if (id.startsWith('region:')) regionIds.push(id.slice('region:'.length));
    });
    return { cardIds, regionIds };
  }, [selectedIds]);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  // 拖动期间关闭节点位移过渡：给容器挂 canvas-dragging 标记类，CSS 全局关过渡，跟手优先。
  const handleNodeDragStart: OnNodeDrag = useCallback(() => {
    wrapperRef.current?.classList.add('canvas-dragging');
    draggingRef.current = true;
  }, []);

  /** 卡片中心此刻的画布绝对坐标（槽内卡的 position 是相对区域的，得先加回区域原点）。 */
  const cardCenterOf = useCallback((node: Node, cardId: string): { x: number; y: number } => {
    const spot = slotCardsRef.current.get(cardId);
    const origin = spot
      ? useCanvasRegionStore.getState().regions.find(r => r.id === spot.regionId)
      : undefined;
    const size = cardSizeOf(spot?.reveal ?? 'full');
    return {
      x: node.position.x + (origin?.x ?? 0) + size.w / 2,
      y: node.position.y + (origin?.y ?? 0) + size.h / 2,
    };
  }, []);

  // 拖动中只做一件事：卡片中心压在哪个空槽上就把那个槽点亮。命中没变就一个 state 也不动，
  // 免得每一帧都惊动区域节点（重渲染 = 拖动掉帧）。
  const handleNodeDrag: OnNodeDrag = useCallback((_e, node) => {
    if (!node.id.startsWith('card:')) return;
    const cardId = node.id.slice('card:'.length);
    const hit = hitEmptySlot(dropRegionsRef.current, cardCenterOf(node, cardId));
    if (sameSlotHit(hit, dropHitRef.current)) return;
    dropHitRef.current = hit;
    setSlotOverlay(o => ({ ...o, drop: hit }));
  }, [cardCenterOf]);

  /**
   * 松手裁决（返回是否落了库；没落库的得把节点弹回上一轮位置）：
   *   压在别的空槽上 → 入槽 / 换槽（跨区域时两块区域各写各的槽位）
   *   还在本区域里   → 记一段槽内偏移，位置不弹回，重排后仍在这儿
   *   离区域 60px 外 → 脱槽：槽位腾空、卡片写回绝对坐标变自由卡
   */
  const settleCardDrop = useCallback((node: Node, cardId: string): boolean => {
    const hit = hitEmptySlot(dropRegionsRef.current, cardCenterOf(node, cardId));
    const spot = slotCardsRef.current.get(cardId);
    const regionOf = (id: string) => useCanvasRegionStore.getState().regions.find(r => r.id === id);

    if (!spot) {
      if (!hit) {
        void moveCard(cardId, node.position.x, node.position.y);
        return true;
      }
      const target = regionOf(hit.regionId);
      if (!target) return false;
      void setSlots(target.id, slotOps.setCard(target.slots, hit.slotId, cardId));
      return true;
    }

    const region = regionOf(spot.regionId);
    const placement = region?.render?.placements.find(p => p.slotId === spot.slotId);
    if (!region || !region.render || !placement) return false;

    if (hit && !sameSlotHit(hit, { regionId: spot.regionId, slotId: spot.slotId })) {
      // setCard(..., null) 顺手把偏移抹平：换了槽就该从新槽的原点重新算
      if (hit.regionId === region.id) {
        void setSlots(region.id, slotOps.setCard(slotOps.setCard(region.slots, spot.slotId, null), hit.slotId, cardId));
        return true;
      }
      const target = regionOf(hit.regionId);
      if (!target) return false;
      void setSlots(region.id, slotOps.setCard(region.slots, spot.slotId, null));
      void setSlots(target.id, slotOps.setCard(target.slots, hit.slotId, cardId));
      return true;
    }

    const rel = node.position;
    const box = regionBoxSize(region.render.size, region.render.manifest.hasSecondary);
    if (classifyDrop(box, rel, placement) === 'detach') {
      void setSlots(region.id, slotOps.setCard(region.slots, spot.slotId, null));
      void moveCard(cardId, region.x + rel.x, region.y + rel.y);
      return true;
    }
    void setSlots(region.id, slotOps.setOffset(region.slots, spot.slotId, {
      dx: Math.round(rel.x - placement.x),
      dy: Math.round(rel.y - placement.y),
    }));
    return true;
  }, [cardCenterOf, moveCard, setSlots]);

  const handleNodeDragStop: OnNodeDrag = useCallback((_e, node) => {
    wrapperRef.current?.classList.remove('canvas-dragging');
    draggingRef.current = false;

    let settled = true;
    if (node.id.startsWith('region:')) {
      void moveRegion(node.id.slice('region:'.length), node.position.x, node.position.y);
    } else {
      settled = settleCardDrop(node, node.id.slice('card:'.length));
    }

    // 落点高亮与 hover 一起清：这一拖很可能刚换了槽位归属，卡片那边不会再补一次 mouseleave
    dropHitRef.current = null;
    setSlotOverlay(o => (o.drop || o.hover ? SLOT_OVERLAY_EMPTY : o));
    // 落库 → store 更新 → rfNodes 重建 → 上面的同步 effect 接管；没落库的（区域 / 槽位对不上）
    // 就地弹回上一轮，免得 liveNodes 停在半路。
    pendingSyncRef.current = false;
    if (!settled) setLiveNodes(withSelection(rfNodesRef.current, selectedIdsRef.current));
  }, [moveRegion, settleCardDrop]);

  // 槽内卡片的标题变了 → 带图例（secondary）的模板要重跑一次。跟的是 store 里的标题，
  // 也就是**落库那一刻**（卡片打字每 800ms 才落一次），不跟每一次按键。
  const cardTitleById = useMemo(() => new Map(cards.map(c => [c.id, c.title])), [cards]);
  const secondarySigRef = useRef(new Map<string, string>());
  useEffect(() => {
    regions.forEach(region => {
      if (!region.render?.manifest.hasSecondary) return;
      const sig = collectSlotCards(region.slots)
        .map(({ cardId }) => cardTitleById.get(cardId) ?? '')
        .join('');
      const known = secondarySigRef.current.get(region.id);
      if (known === sig) return;
      secondarySigRef.current.set(region.id, sig);
      // 刚上屏的空区域不必白跑一趟（此刻的图例本来就是空的）
      if (known === undefined && !sig) return;
      void rerenderRegion(region.id);
    });
  }, [regions, cardTitleById, rerenderRegion]);

  // 双击画布空白 = 在落点新建一张写作卡（zoomOnDoubleClick 早已关掉，双击手势本就空着）。
  // 捕获阶段 + 只认 pane 本体：卡片 / 区域内的双击（改标题、改槽位标签等）目标不是 pane，
  // 天然不受影响。
  const handleDoubleClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains('react-flow__pane')) return;
    const pos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    void addCardAt(scope, pos.x, pos.y);
  }, [screenToFlowPosition, addCardAt, scope]);

  // 「插到画布」的落点：视口中央（模板库面板据此再按区域尺寸摆一摆）
  const getInsertPoint = useCallback(() => {
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
  }, [screenToFlowPosition]);

  /** 孤儿「放回画布」：能落回它此刻显示的位置就落回去，否则摆到视口中央。 */
  const handleRestoreOrphan = useCallback((cardId: string) => {
    const remembered = orphanRestoreRef.current;
    const pos = remembered?.id === cardId ? remembered.pos : getInsertPoint();
    void setCardCollapsed(cardId, false, pos);
    setOrphanQueue(q => q.filter(id => id !== cardId));
  }, [getInsertPoint, setCardCollapsed]);

  const handleDeleteOrphan = useCallback((cardId: string) => {
    void removeCard(cardId);
    setOrphanQueue(q => q.filter(id => id !== cardId));
  }, [removeCard]);

  // ── 删除与撤销（画布框选 · 批 1）──────────────────────────────────────────────
  // 撤销栈只在内存里，且不跨范围：换书 / 换主题就清掉，免得把别处的卡撤回到这块画布上。
  useEffect(() => { clearDeleteUndo(); }, [scope]);

  /** 删掉框住的这一批（操作条上的「删除」/ Delete 键）。删完顺手退出框选模式，拖拽恢复平移。 */
  const handleDeleteSelection = useCallback(() => {
    const { cardIds, regionIds } = selectionRef.current;
    if (cardIds.length + regionIds.length === 0) return;
    clearSelection();
    setBoxSelectMode(false);
    runDelete(cardIds, regionIds);
  }, [clearSelection, runDelete]);

  const handleUndoDelete = useCallback(() => {
    if (!canUndoDelete()) return;
    void undoLastDelete().then(snapshot => {
      if (!snapshot) return;
      toast.success(`已撤销删除，恢复${countLabel(snapshot.cards.length, snapshot.regions.length)}`);
    });
  }, []);

  // Esc 取消选择；Delete / Backspace 删掉框住的这批；Ctrl/⌘+Z 撤销上一次批量删除。
  // 焦点在卡片正文 / 输入框里时一概不拦，那里的退格与撤销归编辑器自己
  //（不然打字打到一半按退格，删掉的是整张卡）。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { clearSelection(); return; }
      if (isEditingTarget(e.target)) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const { cardIds, regionIds } = selectionRef.current;
        if (cardIds.length + regionIds.length === 0) return;
        e.preventDefault();
        handleDeleteSelection();
        return;
      }
      const undoKey = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z';
      if (!undoKey) return;
      e.preventDefault();
      handleUndoDelete();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [clearSelection, handleDeleteSelection, handleUndoDelete]);

  // 空画布：给一个直接开写的入口。loadedScopeKey 对上才算「确实是空的」，
  // 否则首次加载那一瞬间会闪一下空态。
  if (cards.length === 0 && regions.length === 0 && loadedScopeKey === scopeKey(scope)) {
    return (
      <div className="h-full flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-sm text-muted-foreground/60 text-center leading-relaxed">
          这块画布还是空的<br />
          双击空白处，或点这里写第一张卡片
        </p>
        <Button size="sm" className="rounded-lg gap-1.5" onClick={() => { void addCardAt(scope, 0, 0); }}>
          写一张卡片
        </Button>
      </div>
    );
  }

  return (
    // 画布级样式预设写成容器上的内联变量：容器里的一切（卡片、区域、工具行）走 CSS 级联
    // 就吃到了，区域级那层再压在各自的节点上（见 rfNodes）。
    <div
      ref={bindWrapperRef}
      className="relative w-full h-full"
      style={containerStyleTokens as CSSProperties}
      onDoubleClickCapture={handleDoubleClickCapture}
    >
      <CanvasErrorBoundary label="inner">
        {/* 槽位的此刻态（落点高亮 / hover 的那张槽内卡）直达区域节点：RF 的节点组件就渲在
            ReactFlow 的子树里，context 穿得过去，节点对象一个字不用改 */}
        <SlotOverlayContext.Provider value={slotOverlay}>
          <ReactFlow
            nodes={liveNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDragStart={handleNodeDragStart}
            onNodeDrag={handleNodeDrag}
            onNodeDragStop={handleNodeDragStop}
            onSelectionStart={handleSelectionStart}
            onSelectionEnd={handleSelectionEnd}
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            nodesDraggable
            // 框选（批量删除 · 批 1）：碰到就算选中（Partial），两条触发路径——
            // 按住 Shift 拖拽随时能画框；开了框选开关则左键拖拽即画框，平移让给中 / 右键。
            selectionMode={SelectionMode.Partial}
            selectionKeyCode="Shift"
            selectionOnDrag={boxSelectMode}
            panOnDrag={boxSelectMode ? PAN_BUTTONS : true}
            // 删除走卡头 / 标题条 / 框选操作条那三个入口，禁用 React Flow 自带删除键（避免删了画布却没删库）
            deleteKeyCode={null}
            minZoom={0.2}
            maxZoom={2}
            // 关掉「双击缩放」：双击手势全部让位给「双击空白建卡」与卡内的双击进编辑，
            // 否则双击卡片标题会被 React Flow 抢去放大，编辑触发不了。缩放仍可用滚轮/按钮。
            zoomOnDoubleClick={false}
            proOptions={PRO_OPTIONS}
            zIndexMode="manual"
          >
          </ReactFlow>
        </SlotOverlayContext.Provider>
      </CanvasErrorBoundary>

      {/* 右上工具行：框选开关 / 组件库 / 模板库 / 资产审核 / 我的资产 */}
      <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
        <button
          type="button"
          data-testid="box-select-toggle"
          title={boxSelectMode ? '退出框选（拖拽恢复平移）' : '框选：拖拽画框选中卡片与区域（平移改用中键 / 右键）'}
          aria-pressed={boxSelectMode}
          onClick={() => setBoxSelectMode(v => !v)}
          className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium shadow-sm backdrop-blur transition-colors ${boxSelectMode
            ? 'border-[var(--canvas-accent)] bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent-title)]'
            : 'border-[var(--canvas-node-bd)] bg-background/90 text-foreground hover:bg-accent'}`}
        >
          <SquareDashedMousePointer className="h-3.5 w-3.5" strokeWidth={1.75} /> 框选
        </button>
        <ComponentLibraryEntry />
        <TemplateLibraryEntry scope={scope} getInsertPoint={getInsertPoint} />
        <AssetReviewEntry />
        <AssetManagerEntry />
      </div>

      {/* 顶部中间：AI 正在预览一份样式预设草稿（不落库，随时退得出去） */}
      {stylePreview && (
        <StylePreviewBar name={stylePreview.name} onExit={handleExitStylePreview} />
      )}

      {/* 框选出来的一批：底部中间浮条（删除不弹二次确认，Ctrl/⌘+Z 撤销兜底） */}
      <SelectionActionBar
        cardCount={selection.cardIds.length}
        regionCount={selection.regionIds.length}
        onDelete={handleDeleteSelection}
        onClear={clearSelection}
      />

      {/* 区域标题条「编辑代码」：同一个模板库面板，开成「编辑这块区域」的模式 */}
      <TemplateLibraryPanel
        open={editRegionId !== null}
        onOpenChange={open => { if (!open) setEditRegionId(null); }}
        scope={scope}
        getInsertPoint={getInsertPoint}
        editingRegionId={editRegionId ?? undefined}
      />

      <CanvasZoomPill zoomIn={zoomIn} zoomOut={zoomOut} fitView={fitView} />

      {/* 孤儿卡：**编辑正文**把最后一处引用删掉了，那张收起卡就没有入口了，当面问一句放回还是
          删掉（多个孤儿逐个弹）。删卡 / 删区域那条路不经过这里——那边的孤儿跟着一起删，
          由撤销兜底（见 services/canvas/batchDelete）。 */}
      <OrphanCardDialog
        cardId={orphanQueue[0] ?? null}
        onRestore={handleRestoreOrphan}
        onDelete={handleDeleteOrphan}
      />
    </div>
  );
}
