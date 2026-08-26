/**
 * LayoutRegionNode.tsx — 画布上的模板区域（画布布局模板 · 批 2）
 *
 * 区域 = React Flow 的父节点，槽里的卡片是它的 parentId 子节点（在 CanvasInner 装配）。
 * 所以本组件**不渲卡片**，只渲三层：
 *   标题条（唯一可拖手柄，dragHandle='.tpl-region-head'）
 *   皮肤层（模板产的 HTML 文档，塞进 sandbox="" + pointer-events:none 的 iframe，同组件方块口径）
 *   槽位层（每个 placement 一个框：空槽是「＋ 标签」的建卡入口，有卡的槽只留一条 hover 工具条）
 *
 * 所有槽位操作都是 slotOps 的纯函数 → setSlots → 重跑 layout，代码一个字不改（产品口径）。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { useCanvasRegionStore } from '@/stores/canvasRegionStore';
import { useCanvasCardStore } from '@/stores/canvasCardStore';
import {
  SECONDARY_W, collectSlotCards, slotOps,
  type FlatSlot, type Placement, type RawSlot, type SlotModel,
} from '@/services/canvas/templateEngine';
import { RegionParamsPanel } from './RegionParamsPanel';
import { SlotToolbar, type SlotAction } from './SlotToolbar';
import { useSlotOverlay } from './slotOverlay';
import { PresentationLockMenu } from './PresentationLockMenu';
import type { PresentationLockAspect } from '@/services/presentation/locks';

const MODEL_LABEL: Record<SlotModel, string> = { list: '列表', tree: '树', grid: '格子' };
/** 骨架跑不出来时区域的兜底尺寸：只剩标题条与一行红字，得有个盒子接着 */
const FALLBACK_SIZE = { w: 480, h: 160 };

export interface LayoutRegionNodeData {
  regionId: string;
  /** 点了就删，不弹窗（同删卡口径）：槽里的卡释放成自由卡，撤销由画布层的删除栈兜底 */
  onRequestDelete?: (regionId: string) => void;
  /** 「编辑代码」= 请画布把模板库面板开成「编辑这块区域」的模式 */
  onEditCode?: (regionId: string) => void;
  /**
   * 此刻这批样式预设覆盖的签名（画布资产 V2.1 · 批 3）：覆盖值本身写在节点的 style 上，
   * 这个字段只是给画布层判断「要不要重建节点对象」用的。
   */
  styleSignature?: string;
  presentationLocks?: { layout?: boolean; presentation?: boolean };
  onPresentationLockChange?: (
    regionId: string,
    aspect: PresentationLockAspect,
    expected: boolean,
    locked: boolean,
  ) => void | Promise<void>;
  [key: string]: unknown;
}
export type LayoutRegionRFNode = Node<LayoutRegionNodeData, 'layoutRegion'>;

/** 区域节点的外框尺寸：皮肤宽 + 图例栏宽（有图例才加）。CanvasInner 摆节点也用它。 */
export function regionBoxSize(size: { w: number; h: number } | undefined, hasSecondary: boolean): { w: number; h: number } {
  const base = size ?? FALLBACK_SIZE;
  return { w: base.w + (hasSecondary ? SECONDARY_W : 0), h: base.h };
}

const newId = () => crypto.randomUUID();

function LayoutRegionNodeInner({ data }: NodeProps<LayoutRegionRFNode>) {
  const regionId = data.regionId;
  const region = useCanvasRegionStore(s => s.regions.find(r => r.id === regionId));
  const setSlots = useCanvasRegionStore(s => s.setSlots);
  const setParams = useCanvasRegionStore(s => s.setParams);
  const addCardAt = useCanvasCardStore(s => s.addCardAt);
  const saveCardContent = useCanvasCardStore(s => s.saveCardContent);
  const moveCard = useCanvasCardStore(s => s.moveCard);

  // 落点高亮与「哪张槽内卡正被 hover」都是画布那边的此刻态（见 slotOverlay）
  const { dropSlotId, hoverSlotId } = useSlotOverlay(regionId);

  const [paramsOpen, setParamsOpen] = useState(false);
  const [labelEditId, setLabelEditId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);

  const skinDoc = region?.render?.skinDoc ?? '';
  // srcdoc 走 JS property（同 CompBlockNode / 模板库面板：属性写法不保证触发重新加载）
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !skinDoc) return;
    frame.srcdoc = skinDoc;
  }, [skinDoc]);

  // 参数面板：点区域外收起（同卡片退编辑态的口径，用捕获阶段的 pointerdown）
  useEffect(() => {
    if (!paramsOpen) return;
    const onDown = (e: PointerEvent) => {
      const root = rootRef.current;
      const target = e.target as HTMLElement | null;
      if (!root || (target && root.contains(target))) return;
      setParamsOpen(false);
    };
    document.addEventListener('pointerdown', onDown, { capture: true });
    return () => document.removeEventListener('pointerdown', onDown, { capture: true });
  }, [paramsOpen]);

  const flatById = useMemo(() => {
    const map = new Map<string, FlatSlot>();
    region?.render?.flat.forEach(s => map.set(s.id, s));
    return map;
  }, [region?.render?.flat]);

  /** 槽位（或整棵子树）被删掉时，槽里的卡按最后一次渲染的绝对坐标释放成自由卡，不删卡。 */
  const releaseGoneCards = useCallback((before: RawSlot[], after: RawSlot[]) => {
    if (!region) return;
    const kept = new Set(collectSlotCards(after).map(c => c.cardId));
    const placements = region.render?.placements ?? [];
    collectSlotCards(before).forEach(({ slotId, cardId }) => {
      if (kept.has(cardId)) return;
      const placement = placements.find(p => p.slotId === slotId);
      const raw = slotOps.findSlot(before, slotId);
      const dx = raw?.offset?.dx ?? 0;
      const dy = raw?.offset?.dy ?? 0;
      void moveCard(cardId, region.x + (placement?.x ?? 0) + dx, region.y + (placement?.y ?? 0) + dy);
    });
  }, [region, moveCard]);

  const apply = useCallback((next: RawSlot[], rows?: number, cols?: number) => {
    if (!region) return;
    releaseGoneCards(region.slots, next);
    void setSlots(region.id, next, rows, cols);
  }, [region, releaseGoneCards, setSlots]);

  const handleSlotAct = useCallback((slotId: string, act: SlotAction) => {
    if (!region) return;
    const slots = region.slots;
    switch (act) {
      case 'ins-before': apply(slotOps.insertBefore(slots, slotId, newId)); break;
      case 'ins-after': apply(slotOps.insertAfter(slots, slotId, newId)); break;
      case 'up': apply(slotOps.moveUp(slots, slotId)); break;
      case 'down': apply(slotOps.moveDown(slots, slotId)); break;
      case 'add-child': apply(slotOps.addChild(slots, slotId, newId)); break;
      case 'add-sibling': apply(slotOps.addSibling(slots, slotId, newId)); break;
      case 'collapse': apply(slotOps.toggleCollapse(slots, slotId)); break;
      case 'reveal-full': apply(slotOps.setReveal(slots, slotId, 'full')); break;
      case 'reveal-title': apply(slotOps.setReveal(slots, slotId, 'title')); break;
      case 'reveal-dot': apply(slotOps.setReveal(slots, slotId, 'dot')); break;
      case 'reset-offset': apply(slotOps.setOffset(slots, slotId, { dx: 0, dy: 0 })); break;
      case 'del': {
        // 格子模型：一格至少留一个槽位，删最后一个只把卡清出去，格子还在（同 demo 口径）
        const target = slotOps.findSlot(slots, slotId);
        const lastInCell = region.slotModel === 'grid' && target?.cell
          && slots.filter(s => s.cell?.row === target.cell?.row && s.cell?.col === target.cell?.col).length <= 1;
        apply(lastInCell ? slotOps.setCard(slots, slotId, null) : slotOps.remove(slots, slotId));
        break;
      }
      default: break;
    }
  }, [region, apply]);

  /** 点空槽 = 就地建一张卡并入槽，标题预填槽位标签（「一周后」这类，省得再敲一遍）。 */
  const handleCreateCard = useCallback(async (slotId: string, placement: Placement, label: string) => {
    if (!region) return;
    const card = await addCardAt(region.scope, region.x + placement.x, region.y + placement.y);
    // 标题预填要赶在卡片挂载前写进 store：卡片只在挂载那一刻读一次标题（见 WritingCardNode）
    if (label) void saveCardContent(card.id, label, '');
    // 建卡是异步的，这中间槽位可能已经被别处改过，落笔前重新取一次最新的槽位数据
    const latest = useCanvasRegionStore.getState().regions.find(r => r.id === region.id);
    await setSlots(region.id, slotOps.setCard(latest?.slots ?? region.slots, slotId, card.id));
  }, [region, addCardAt, saveCardContent, setSlots]);

  const commitLabel = useCallback(() => {
    if (!region || !labelEditId) return;
    apply(slotOps.setLabel(region.slots, labelEditId, labelDraft));
    setLabelEditId(null);
  }, [region, labelEditId, labelDraft, apply]);

  if (!region) return null;

  const { render, error } = region;
  const box = regionBoxSize(render?.size, !!render?.manifest.hasSecondary);

  return (
    <div ref={rootRef} className="tpl-region" data-testid="layout-region">
      {/* 标题条：唯一的拖动手柄（dragHandle），里头的按钮一律 nodrag，否则点一下就把区域拖走了 */}
      <div className="tpl-region-head">
        <span className="tpl-region-name">{region.name || '未命名模板'}</span>
        <span className="tpl-region-tag">{MODEL_LABEL[region.slotModel]}</span>
        {region.slotModel === 'grid' && (
          <>
            <HeadButton
              text="加一行"
              onClick={() => {
                const next = slotOps.addRow(region.slots, region.rows, region.cols, newId);
                apply(next.slots, next.rows, next.cols);
              }}
            />
            <HeadButton
              text="加一列"
              onClick={() => {
                const next = slotOps.addCol(region.slots, region.rows, region.cols, newId);
                apply(next.slots, next.rows, next.cols);
              }}
            />
          </>
        )}
        {data.presentationLocks && data.onPresentationLockChange && (
          <PresentationLockMenu
            {...data.presentationLocks}
            variant="region"
            onChange={(aspect, expected, locked) =>
              data.onPresentationLockChange?.(region.id, aspect, expected, locked)}
          />
        )}
        <HeadButton text="参数" active={paramsOpen} onClick={() => setParamsOpen(v => !v)} />
        <HeadButton text="编辑代码" onClick={() => data.onEditCode?.(region.id)} />
        <HeadButton text="删除区域" danger onClick={() => data.onRequestDelete?.(region.id)} />
      </div>

      {error && <div className="tpl-region-error nodrag">{error}</div>}

      {paramsOpen && (
        <RegionParamsPanel
          decls={render?.manifest.params ?? {}}
          values={region.params}
          onChange={next => { void setParams(region.id, next); }}
        />
      )}

      {render && (
        <iframe
          ref={frameRef}
          className="tpl-region-skin"
          sandbox=""
          scrolling="no"
          title={region.name || '模板皮肤'}
          style={{ width: box.w, height: box.h }}
        />
      )}

      <div className="tpl-slot-layer">
        {(render?.placements ?? []).map(placement => {
          const slot = flatById.get(placement.slotId);
          if (!slot) return null;
          const editing = labelEditId === slot.id;
          const raw = slotOps.findSlot(region.slots, slot.id);
          const hasOffset = !!raw?.offset && (raw.offset.dx !== 0 || raw.offset.dy !== 0);
          const hovered = hoverSlotId === slot.id;
          return (
            <div
              key={slot.id}
              className={`tpl-slot${slot.hasCard ? ' filled' : ' empty'}${dropSlotId === slot.id ? ' drop-target' : ''}${hovered ? ' hovered' : ''}`}
              style={{ left: placement.x, top: placement.y, width: placement.w, height: placement.h }}
            >
              {editing ? (
                <input
                  className="tpl-slot-label-input nodrag nowheel"
                  value={labelDraft}
                  autoFocus
                  onChange={e => setLabelDraft(e.target.value)}
                  onBlur={commitLabel}
                  onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') commitLabel();
                    if (e.key === 'Escape') setLabelEditId(null);
                  }}
                  onPointerDown={e => e.stopPropagation()}
                />
              ) : (
                <span
                  className="tpl-slot-label nodrag"
                  title="双击改标签"
                  onPointerDown={e => e.stopPropagation()}
                  onDoubleClick={() => { setLabelDraft(slot.label); setLabelEditId(slot.id); }}
                >
                  {slot.label || '＋ 标签'}
                </span>
              )}

              {slot.hasCard ? (
                // 有卡的槽只占位：卡片是 RF 子节点，盖在这上面，这里再渲一遍就是两张卡
                <div className="tpl-slot-hold" />
              ) : (
                <button
                  type="button"
                  className="tpl-slot-add nodrag nopan"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={() => { void handleCreateCard(slot.id, placement, slot.label); }}
                >
                  ＋ {slot.label || '点击建卡'}
                </button>
              )}

              <SlotToolbar
                model={region.slotModel}
                slot={slot}
                hasOffset={hasOffset}
                shown={hovered}
                onAct={act => handleSlotAct(slot.id, act)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HeadButton({ text, onClick, danger, active, disabled, title }: {
  text: string;
  onClick: () => void;
  danger?: boolean;
  active?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      className={`tpl-region-btn nodrag nopan${danger ? ' danger' : ''}${active ? ' active' : ''}`}
      disabled={disabled}
      title={title}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); onClick(); }}
    >
      {text}
    </button>
  );
}

export const LayoutRegionNodeComp = memo(LayoutRegionNodeInner, (a, b) => a.id === b.id && a.data === b.data);
