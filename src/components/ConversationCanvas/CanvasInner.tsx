/**
 * ConversationCanvas — 画布编排组件
 *
 * 画布上有两种公民：写作卡片（WritingCardNode，文档流卡 + `/` 菜单 + 组件库）与模板区域
 * （LayoutRegionNode，布局模板长出来的一块 Frame）。卡片要么自由摆在画布上，要么落在某个
 * 区域的槽位里——落在槽里时它是区域节点的 `parentId` 子节点，位置由模板的 layout 说了算。
 *
 * 本组件负责把两个 store 装配成 React Flow 节点，并接住这些事：双击空白建卡、拖动落库、
 * 删卡 / 删区域二次确认、槽位露出程度切换。视图控件见 ./CanvasZoomPill。
 *
 * 拖动松手的裁决（批 3）全在 settleCardDrop 一处：入槽 / 换槽 / 记槽内偏移 / 脱槽四选一，
 * 几何判定是纯函数（services/canvas/slotDrop.ts），这里只负责把「此刻的盒子」喂进去、
 * 把结果写回 store。拖动中一次库也不落、一次 rerender 也不跑。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import {
  ReactFlow,
  useReactFlow,
  applyNodeChanges,
  type Node,
  type OnNodeDrag,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './canvas.css';

import { useCanvasCardStore } from '@/stores/canvasCardStore';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { scopeKey, type CanvasScope } from '@/services/canvasService';
import { collectSlotCards, slotOps, type Reveal } from '@/services/canvas/templateEngine';
import { gcOrphanCardMedia } from '@/services/canvas/cardMedia';
import {
  classifyDrop, hitEmptySlot, sameSlotHit, type DropRegionBox, type SlotHit,
} from '@/services/canvas/slotDrop';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Trash2 } from 'lucide-react';
import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import { CanvasZoomPill } from './CanvasZoomPill';
import { ComponentLibraryEntry } from './ComponentLibraryPanel';
import { TemplateLibraryEntry, TemplateLibraryPanel } from './TemplateLibraryPanel';
import { useReadingPanelCompensation } from './hooks/useReadingPanelCompensation';
import {
  WRITING_CARD_DOT_SIZE, WRITING_CARD_HEIGHT, WRITING_CARD_TITLE_HEIGHT, WRITING_CARD_WIDTH,
  type WritingCardNodeData,
} from './WritingCardNode';
import { regionBoxSize } from './LayoutRegionNode';
import { readCanvasTokens } from './canvasTokens';
import { NODE_TYPES } from './constants';
import { SLOT_OVERLAY_EMPTY, SlotOverlayContext, type SlotOverlayValue } from './slotOverlay';
import type { ConversationCanvasProps } from './types';

const FIT_VIEW_OPTIONS = { padding: 0.2 };
const PRO_OPTIONS = { hideAttribution: true };

/** 卡片的盒子只由露出程度决定（模板不决定卡片大小，只决定放哪）。 */
function cardSizeOf(reveal: Reveal): { w: number; h: number } {
  if (reveal === 'dot') return { w: WRITING_CARD_DOT_SIZE, h: WRITING_CARD_DOT_SIZE };
  return { w: WRITING_CARD_WIDTH, h: reveal === 'title' ? WRITING_CARD_TITLE_HEIGHT : WRITING_CARD_HEIGHT };
}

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
  const regions = useCanvasRegionStore(s => s.regions);
  const loadRegions = useCanvasRegionStore(s => s.loadRegions);
  const moveRegion = useCanvasRegionStore(s => s.moveRegion);
  const removeRegion = useCanvasRegionStore(s => s.removeRegion);
  const setSlots = useCanvasRegionStore(s => s.setSlots);
  const rerenderRegion = useCanvasRegionStore(s => s.rerender);
  const { fitView, zoomIn, zoomOut, screenToFlowPosition } = useReactFlow();

  // 用 primitives 做 memo 依赖，避免父层 inline scope 对象每帧换身份触发重载
  const scopeKind = scopeProp.kind;
  const scopeId = scopeProp.id;
  const scope = useMemo<CanvasScope>(() => ({ kind: scopeKind, id: scopeId }), [scopeKind, scopeId]);

  const [pendingDeleteCardId, setPendingDeleteCardId] = useState<string | null>(null);
  const [pendingDeleteRegionId, setPendingDeleteRegionId] = useState<string | null>(null);
  // 标题条「编辑代码」打开的模板库面板（编辑区域模式），面板开关归画布持有
  const [editRegionId, setEditRegionId] = useState<string | null>(null);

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

  const handleRequestDeleteCard = useCallback((cardId: string) => setPendingDeleteCardId(cardId), []);
  const handleRequestDeleteRegion = useCallback((regionId: string) => setPendingDeleteRegionId(regionId), []);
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

  // 位置没变就复用上一轮的节点对象：打字每 800ms 落一次库，cards 数组随之换身份——不缓存的话
  // 每次都造出新节点对象，xyflow 会清掉全画布的测量值反复重测，卡片自己也会跟着白重渲一遍。
  const cardNodeCacheRef = useRef(new Map<string, Node>());
  const regionNodeCacheRef = useRef(new Map<string, Node>());
  const rfNodes = useMemo<Node[]>(() => {
    // 区域父节点。data 里只放 regionId：区域的事实源在 store，节点对象只是个壳。
    const nextRegions = new Map<string, Node>();
    const regionNodes = regions.map(region => {
      const box = regionBoxSize(region.render?.size, !!region.render?.manifest.hasSecondary);
      const hit = regionNodeCacheRef.current.get(region.id);
      const style = hit?.style as { width?: number; height?: number } | undefined;
      if (hit && hit.position.x === region.x && hit.position.y === region.y
        && style?.width === box.w && style?.height === box.h) {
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
          onRequestDelete: handleRequestDeleteRegion,
          onEditCode: handleEditRegionCode,
        },
        selectable: false,
        connectable: false,
        style: { width: box.w, height: box.h },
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
    const nextCards = new Map<string, Node>();
    const cardNodes = cards.map(card => {
      const spot = slotCards.get(card.id);
      const reveal: Reveal = spot?.reveal ?? 'full';
      const parentId = spot ? `region:${spot.regionId}` : undefined;
      const x = spot ? spot.x : card.x;
      const y = spot ? spot.y : card.y;
      const { w: width, h: height } = cardSizeOf(reveal);

      const hit = cardNodeCacheRef.current.get(card.id);
      if (hit && hit.position.x === x && hit.position.y === y && hit.parentId === parentId
        && (hit.data as WritingCardNodeData).reveal === (spot ? reveal : undefined)) {
        nextCards.set(card.id, hit);
        return hit;
      }
      const node: Node = {
        id: `card:${card.id}`,
        type: 'writingCard',
        position: { x, y },
        ...(parentId ? { parentId } : {}),
        data: {
          cardId: card.id,
          onRequestDelete: handleRequestDeleteCard,
          ...(spot
            ? { reveal, inSlot: true, onRequestReveal: handleRequestReveal, onHoverChange: handleCardHover }
            : {}),
        },
        // 卡片是自成一体的写作区：不参与 RF 选中（选中态由自己的编辑态描边表达）、不接连线
        selectable: false,
        connectable: false,
        style: { width, height },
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

    // 父节点必须排在子节点前面（@xyflow/react 12 的硬要求）
    return [
      ...regionNodes,
      ...cardNodes.filter(n => n.parentId),
      ...cardNodes.filter(n => !n.parentId),
    ];
  }, [
    cards, regions, slotCards,
    handleRequestDeleteCard, handleRequestDeleteRegion, handleRequestReveal,
    handleEditRegionCode, handleCardHover,
  ]);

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

  useEffect(() => {
    if (draggingRef.current) { pendingSyncRef.current = true; return; }
    setLiveNodes(rfNodes);
  }, [rfNodes]);

  const onNodesChange: OnNodesChange = useCallback(changes => {
    setLiveNodes(nds => applyNodeChanges(changes, nds));
  }, []);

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
    if (!settled) setLiveNodes(rfNodesRef.current);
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

  // 删卡二次确认：卡里可能写了不少字，误删不可撤销
  const handleConfirmDeleteCard = useCallback(() => {
    const id = pendingDeleteCardId;
    setPendingDeleteCardId(null);
    if (id) void removeCard(id);
  }, [pendingDeleteCardId, removeCard]);

  // 删区域：槽里的卡片按最后一次渲染的绝对坐标释放成自由卡，不跟着区域一起删
  const handleConfirmDeleteRegion = useCallback(() => {
    const id = pendingDeleteRegionId;
    setPendingDeleteRegionId(null);
    if (!id) return;
    const region = useCanvasRegionStore.getState().regions.find(r => r.id === id);
    if (region) {
      const placements = region.render?.placements ?? [];
      collectSlotCards(region.slots).forEach(({ slotId, cardId }) => {
        const placement = placements.find(p => p.slotId === slotId);
        const offset = slotOps.findSlot(region.slots, slotId)?.offset;
        void moveCard(
          cardId,
          region.x + (placement?.x ?? 0) + (offset?.dx ?? 0),
          region.y + (placement?.y ?? 0) + (offset?.dy ?? 0),
        );
      });
    }
    void removeRegion(id);
  }, [pendingDeleteRegionId, moveCard, removeRegion]);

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
    <div ref={bindWrapperRef} className="relative w-full h-full" onDoubleClickCapture={handleDoubleClickCapture}>
      <CanvasErrorBoundary label="inner">
        {/* 槽位的此刻态（落点高亮 / hover 的那张槽内卡）直达区域节点：RF 的节点组件就渲在
            ReactFlow 的子树里，context 穿得过去，节点对象一个字不用改 */}
        <SlotOverlayContext.Provider value={slotOverlay}>
          <ReactFlow
            nodes={liveNodes}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDragStart={handleNodeDragStart}
            onNodeDrag={handleNodeDrag}
            onNodeDragStop={handleNodeDragStop}
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            nodesDraggable
            // 删除走自定义二次确认弹窗，禁用 React Flow 自带删除键（避免删了画布却没删库）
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

      {/* 右上工具行：组件库 / 模板库 */}
      <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
        <ComponentLibraryEntry />
        <TemplateLibraryEntry scope={scope} getInsertPoint={getInsertPoint} />
      </div>

      {/* 区域标题条「编辑代码」：同一个模板库面板，开成「编辑这块区域」的模式 */}
      <TemplateLibraryPanel
        open={editRegionId !== null}
        onOpenChange={open => { if (!open) setEditRegionId(null); }}
        scope={scope}
        getInsertPoint={getInsertPoint}
        editingRegionId={editRegionId ?? undefined}
      />

      <CanvasZoomPill zoomIn={zoomIn} zoomOut={zoomOut} fitView={fitView} />

      {/* 删写作卡二次确认（卡里可能写了不少字，删了不可撤销） */}
      <Dialog open={pendingDeleteCardId !== null} onOpenChange={open => { if (!open) setPendingDeleteCardId(null); }}>
        <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
          <DialogHeader className="items-center gap-3 text-center">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <Trash2 className="h-[18px] w-[18px]" />
              </span>
              <DialogTitle className="text-base font-semibold">删除这张卡片？</DialogTitle>
            </div>
            <DialogDescription className="text-center leading-relaxed">
              卡片里写的内容会一起删掉，此操作不可撤销。
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 flex justify-center gap-3">
            <Button variant="outline" size="lg" className="min-w-[96px] rounded-xl" onClick={() => setPendingDeleteCardId(null)}>
              取消
            </Button>
            <Button variant="destructive" size="lg" className="min-w-[96px] rounded-xl" onClick={handleConfirmDeleteCard}>
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 删模板区域二次确认（同删卡的样式；卡片不跟着删，落回画布上） */}
      <Dialog open={pendingDeleteRegionId !== null} onOpenChange={open => { if (!open) setPendingDeleteRegionId(null); }}>
        <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
          <DialogHeader className="items-center gap-3 text-center">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <Trash2 className="h-[18px] w-[18px]" />
              </span>
              <DialogTitle className="text-base font-semibold">删除这个模板区域？</DialogTitle>
            </div>
            <DialogDescription className="text-center leading-relaxed">
              里面的卡片会留在画布上。
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 flex justify-center gap-3">
            <Button variant="outline" size="lg" className="min-w-[96px] rounded-xl" onClick={() => setPendingDeleteRegionId(null)}>
              取消
            </Button>
            <Button variant="destructive" size="lg" className="min-w-[96px] rounded-xl" onClick={handleConfirmDeleteRegion}>
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
