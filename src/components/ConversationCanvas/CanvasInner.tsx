/**
 * ConversationCanvas — 画布编排组件
 *
 * 画布上只有一种一等公民：写作卡片（WritingCardNode，文档流卡 + `/` 菜单 + 组件库）。
 * 本组件负责把 canvasCardStore 里的卡片渲染成 React Flow 节点，并接住三件事：
 * 双击空白建卡、拖动落库、删卡二次确认。视图控件见 ./CanvasZoomPill。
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
import { scopeKey, type CanvasScope } from '@/services/canvasService';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Trash2 } from 'lucide-react';
import { CanvasErrorBoundary } from './CanvasErrorBoundary';
import { CanvasZoomPill } from './CanvasZoomPill';
import { ComponentLibraryEntry } from './ComponentLibraryPanel';
import { TemplateLibraryEntry } from './TemplateLibraryPanel';
import { useReadingPanelCompensation } from './hooks/useReadingPanelCompensation';
import { WRITING_CARD_HEIGHT, WRITING_CARD_WIDTH } from './WritingCardNode';
import { NODE_TYPES } from './constants';
import type { ConversationCanvasProps } from './types';

const FIT_VIEW_OPTIONS = { padding: 0.2 };
const PRO_OPTIONS = { hideAttribution: true };

export function CanvasInner({ scope: scopeProp, readingPanelWidth = 0 }: ConversationCanvasProps) {
  const cards = useCanvasCardStore(s => s.cards);
  const loadedScopeKey = useCanvasCardStore(s => s.loadedScopeKey);
  const loadCards = useCanvasCardStore(s => s.loadCards);
  const addCardAt = useCanvasCardStore(s => s.addCardAt);
  const moveCard = useCanvasCardStore(s => s.moveCard);
  const removeCard = useCanvasCardStore(s => s.removeCard);
  const { fitView, zoomIn, zoomOut, screenToFlowPosition } = useReactFlow();

  // 用 primitives 做 memo 依赖，避免父层 inline scope 对象每帧换身份触发重载
  const scopeKind = scopeProp.kind;
  const scopeId = scopeProp.id;
  const scope = useMemo<CanvasScope>(() => ({ kind: scopeKind, id: scopeId }), [scopeKind, scopeId]);

  const [pendingDeleteCardId, setPendingDeleteCardId] = useState<string | null>(null);

  // 容器同时给两处用：拖动标记类走 ref，ResizeObserver 走 state（空画布→建第一张卡时
  // 容器才挂上，必须让观察者重新接一次）。
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [wrapperElement, setWrapperElement] = useState<HTMLDivElement | null>(null);
  const bindWrapperRef = useCallback((element: HTMLDivElement | null) => {
    wrapperRef.current = element;
    setWrapperElement(element);
  }, []);
  useReadingPanelCompensation(wrapperElement, readingPanelWidth);

  // 画布自己负责载入：用户可能只开右栏画布、不开左栏对话，不能依赖别处已 load
  useEffect(() => {
    void loadCards(scope);
  }, [scope, loadCards]);

  // 写作卡片 → RF 节点。data 里只放 cardId 与删除入口：正文与标题的事实源在卡片自己的
  // 编辑器里（见 WritingCardNode），塞进 data 会让每次防抖落库都把内容灌回编辑器、光标跳回开头。
  const handleRequestDeleteCard = useCallback((cardId: string) => setPendingDeleteCardId(cardId), []);
  // 位置没变就复用上一轮的节点对象：打字每 800ms 落一次库，cards 数组随之换身份——不缓存的话
  // 每次都造出新节点对象，xyflow 会清掉全画布的测量值反复重测，卡片自己也会跟着白重渲一遍。
  const cardNodeCacheRef = useRef(new Map<string, Node>());
  const rfNodes = useMemo<Node[]>(() => {
    const next = new Map<string, Node>();
    const list = cards.map(card => {
      const hit = cardNodeCacheRef.current.get(card.id);
      if (hit && hit.position.x === card.x && hit.position.y === card.y) {
        next.set(card.id, hit);
        return hit;
      }
      const node: Node = {
        id: `card:${card.id}`,
        type: 'writingCard',
        position: { x: card.x, y: card.y },
        data: { cardId: card.id, onRequestDelete: handleRequestDeleteCard },
        // 卡片是自成一体的写作区：不参与 RF 选中（选中态由自己的编辑态描边表达）、不接连线
        selectable: false,
        connectable: false,
        style: { width: WRITING_CARD_WIDTH, height: WRITING_CARD_HEIGHT },
        // 白屏防线：卡片尺寸固定，直接给准值，首帧就有盒子
        initialWidth: WRITING_CARD_WIDTH,
        initialHeight: WRITING_CARD_HEIGHT,
        // 手动分层（见 zIndexMode="manual"）
        zIndex: 3,
      };
      next.set(card.id, node);
      return node;
    });
    cardNodeCacheRef.current = next;
    return list;
  }, [cards, handleRequestDeleteCard]);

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

  const handleNodeDragStop: OnNodeDrag = useCallback((_e, node) => {
    wrapperRef.current?.classList.remove('canvas-dragging');
    draggingRef.current = false;
    void moveCard(node.id.slice('card:'.length), node.position.x, node.position.y);
    // 松手落库 → store 更新 → rfNodes 重建 → 上面的同步 effect 接管；这里兜底防漏同步。
    if (pendingSyncRef.current) {
      pendingSyncRef.current = false;
      setLiveNodes(rfNodesRef.current);
    }
  }, [moveCard]);

  // 双击画布空白 = 在落点新建一张写作卡（zoomOnDoubleClick 早已关掉，双击手势本就空着）。
  // 捕获阶段 + 只认 pane 本体：卡片内的双击（改标题等）目标不是 pane，天然不受影响。
  const handleDoubleClickCapture = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains('react-flow__pane')) return;
    const pos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
    void addCardAt(scope, pos.x, pos.y);
  }, [screenToFlowPosition, addCardAt, scope]);

  // 删卡二次确认：卡里可能写了不少字，误删不可撤销
  const handleConfirmDeleteCard = useCallback(() => {
    const id = pendingDeleteCardId;
    setPendingDeleteCardId(null);
    if (id) void removeCard(id);
  }, [pendingDeleteCardId, removeCard]);

  // 空画布：给一个直接开写的入口。loadedScopeKey 对上才算「确实是空的」，
  // 否则首次加载那一瞬间会闪一下空态。
  if (cards.length === 0 && loadedScopeKey === scopeKey(scope)) {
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
        <ReactFlow
          nodes={liveNodes}
          nodeTypes={NODE_TYPES}
          onNodesChange={onNodesChange}
          onNodeDragStart={handleNodeDragStart}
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
      </CanvasErrorBoundary>

      {/* 右上工具行：组件库 / 模板库 */}
      <div className="absolute right-3 top-3 z-30 flex items-center gap-2">
        <ComponentLibraryEntry />
        <TemplateLibraryEntry />
      </div>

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
    </div>
  );
}
