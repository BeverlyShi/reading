/**
 * CanvasNode.tsx — 画布上的簇内节点（C2-S1 BEV-122 / C 方案 S3 BEV-130）
 *
 * S3：按 detail.role 渲染可折叠富卡片——折叠态=标题+一行摘要；展开态=按 5 积木
 * （text/list/table/timeline/quote）渲染分区 + 底部「来自对话」溯源入口。
 * - 展开/收起只绑在标题行，正文不触发收起（保证 quote 文字可选中复制）。
 * - 多开浮起：展开态层级提升由上层给 RF node 设 zIndex 实现（本组件只管视觉）。
 * - 旧（detail===null）节点回退原 w-28 小标签，向后兼容。
 * - 配色走 Tailwind 命名色 + 语义 token（border-border/bg-card/text-foreground…），
 *   不复制原型硬编码 hex，保暗色模式正常（决策 F）。
 */

import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  AlignLeft, ChevronRight, Clock, CornerDownRight, List, MessageSquareText,
  Quote, Table2, type LucideIcon,
} from 'lucide-react';
import type { NodeDetail, Section } from '@/services/canvasService';

export interface CanvasNodeData {
  label: string;
  /** 富节点详情；null/缺省 = 旧节点，回退小标签 */
  detail?: NodeDetail | null;
  /** 展开态（由上层组件 state 驱动，不落库） */
  expanded?: boolean;
  /** 所属簇是否有对话来源（source_message_id 非空），决定「来自对话」入口是否显示 */
  hasSource?: boolean;
  onToggleExpand?: (id: string) => void;
  onJumpToSource?: (id: string) => void;
  /** S5 BEV-132：从本节点发起「深入追问」（hover 工具条触发） */
  onAskFollowup?: (id: string) => void;
  [key: string]: unknown;
}
export type CanvasRFNode = Node<CanvasNodeData, 'canvasNode'>;

// 手柄：默认淡色小点，hover 到节点时放大 + 高亮为主色，便于抓取拖线建边（C3）
const HANDLE_CLS =
  '!w-2 !h-2 !bg-[var(--canvas-handle)] !border !border-background transition-all ' +
  'group-hover:!w-3 group-hover:!h-3 group-hover:!bg-[var(--canvas-accent)] hover:!w-3.5 hover:!h-3.5 hover:!bg-[var(--canvas-accent)]';

// 5 积木类型标签（方案 3）：去彩虹——统一中性灰底，靠左侧钴蓝小图标区分类型。
const TYPE_META: Record<Section['type'], { tag: string; Icon: LucideIcon }> = {
  text:     { tag: '文本',   Icon: AlignLeft },
  list:     { tag: '清单',   Icon: List },
  table:    { tag: '对比表', Icon: Table2 },
  timeline: { tag: '时间线', Icon: Clock },
  quote:    { tag: '引用',   Icon: Quote },
};

function SectionBody({ section }: { section: Section }) {
  switch (section.type) {
    case 'text':
      return <p className="leading-relaxed text-[var(--canvas-body)] whitespace-pre-wrap">{section.body}</p>;
    case 'list':
      return (
        <ul className="flex flex-col gap-1.5">
          {section.items.map((it, i) => (
            <li
              key={i}
              className="relative pl-4 leading-snug text-[var(--canvas-body)] before:absolute before:left-0.5 before:top-[7px] before:h-1 before:w-1 before:rounded-full before:bg-[var(--canvas-accent)]"
            >{it}</li>
          ))}
        </ul>
      );
    case 'table':
      // 去满格线：无竖线，仅行间细横线 + 浅表头，配色全走 --canvas-*。
      return (
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr>
              {section.headers.map((h, i) => (
                <th
                  key={i}
                  className="bg-[var(--canvas-th)] px-2 py-1.5 text-left font-semibold text-[var(--canvas-sum)] first:rounded-tl-md last:rounded-tr-md"
                >{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci} className="border-t border-[var(--canvas-rule)] px-2 py-1.5 align-top text-[var(--canvas-body)]">{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case 'timeline':
      // 左侧细轴 + 钴蓝空心节点；时间钴蓝标题、内容正文色。
      return (
        <div className="flex flex-col">
          {section.items.map((it, i) => (
            <div
              key={i}
              className="relative pb-3 pl-5 last:pb-0
                         before:absolute before:left-[3.5px] before:top-1 before:bottom-0 before:w-px before:bg-[var(--canvas-rule)] last:before:hidden
                         after:absolute after:left-0 after:top-[3px] after:h-[9px] after:w-[9px] after:rounded-full after:border-2 after:border-[var(--canvas-accent)] after:bg-[var(--canvas-node)]"
            >
              <div className="text-[11px] font-semibold text-[var(--canvas-accent-title)]">{it.time}</div>
              <div className="text-[11px] leading-snug text-[var(--canvas-body)]">{it.label}</div>
            </div>
          ))}
        </div>
      );
    case 'quote':
      return (
        <div className="rounded-r-lg border-l-2 border-[var(--canvas-accent)] bg-[var(--canvas-accent-soft)] px-3 py-2">
          <p className="italic leading-relaxed text-[var(--canvas-body)] whitespace-pre-wrap">{section.body}</p>
          {section.source && <div className="mt-1.5 text-right text-[10px] not-italic text-[var(--canvas-sum)]">{section.source}</div>}
        </div>
      );
  }
}

function SectionBlock({ section }: { section: Section }) {
  const { tag, Icon } = TYPE_META[section.type];
  return (
    <div className="py-3 text-xs first:pt-1">
      <div className="mb-2 flex items-center gap-2">
        {section.title && <span className="text-[12.5px] font-semibold text-[var(--canvas-title)]">{section.title}</span>}
        <span className="ml-auto inline-flex items-center gap-1 rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--canvas-chip-tx)]">
          <Icon className="h-2.5 w-2.5 text-[var(--canvas-accent)]" /> {tag}
        </span>
      </div>
      <SectionBody section={section} />
    </div>
  );
}

// S5 BEV-132：节点悬浮工具条——「深入追问」入口（hover 显示，浮于节点上方）。
// 用 bottom-full 让外层贴住节点顶边（零间隙）+ pb-1.5 透明「桥」补齐，避免鼠标
// 从节点移向按钮时经过死区导致 group-hover 失效、工具条提前消失。
// nodrag 阻断拖拽、stopPropagation 阻断节点点击冒泡（避免触发展开/选中）。
// opacity + pointer-events 同步切换，隐藏时不拦截点击。
function NodeTools({ id, onAsk }: { id: string; onAsk?: (id: string) => void }) {
  if (!onAsk) return null;
  return (
    <div className="nodrag absolute bottom-full right-0 z-10 pb-1.5 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto">
      <div className="flex items-center rounded-lg border border-border bg-card p-0.5 shadow-md">
        <button
          type="button"
          onClick={e => { e.stopPropagation(); onAsk(id); }}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-anchor hover:bg-anchor/10"
        >
          <CornerDownRight className="h-3 w-3" /> 深入追问
        </button>
      </div>
    </div>
  );
}

export function CanvasNodeComp({ id, data, selected }: NodeProps<CanvasRFNode>) {
  const detail = data.detail;

  // 旧节点（无 detail）→ 小标签回退，向后兼容
  if (!detail) {
    return (
      <div
        className={
          'group relative w-28 rounded-lg border bg-background px-3 py-1.5 text-xs text-foreground shadow-sm transition-shadow ' +
          (selected ? 'border-[var(--canvas-accent)] ring-2 ring-[var(--canvas-accent)]/45 ring-offset-1 ring-offset-background' : 'border-border')
        }
      >
        <NodeTools id={id} onAsk={data.onAskFollowup} />
        <Handle type="target" position={Position.Top} className={HANDLE_CLS} />
        <span className="block truncate" title={data.label}>{data.label}</span>
        <Handle type="source" position={Position.Bottom} className={HANDLE_CLS} />
      </div>
    );
  }

  const expanded = !!data.expanded;
  const isConcept = detail.role === 'concept';

  // 方案 3 · Slate+Cobalt：核心概念=白卡身 + 左侧钴蓝色条 + 钴蓝淡底标题栏 + 钴蓝标题/圆点；
  // 普通节点=纯白卡 + 深色标题（靠深标题+白卡提亮，不发灰）。配色精确取自 App.css
  // 的 --canvas-* 变量（浅色/暗色各一份），与原型方案 3 完全一致。
  // 视觉走内层容器 + overflow-hidden：钴蓝左边框、淡底标题栏都干净裁切到圆角内
  // （左色条随圆角转弯，无矩形角/缺口）。外层只承载阴影、选中环、手柄。
  const innerBorder = isConcept
    ? 'border-[var(--canvas-node-bd)] border-l-[3px] border-l-[var(--canvas-accent)]'
    : 'border-[var(--canvas-node-bd)]';
  const stateCls = expanded
    ? 'shadow-[var(--canvas-shadow-lg)]'
    : 'shadow-[var(--canvas-shadow)] hover:shadow-[var(--canvas-shadow-lg)]';
  const selectedCls = selected ? 'ring-2 ring-[var(--canvas-accent)]/45 ring-offset-1 ring-offset-background' : '';

  return (
    <div
      className={
        'group relative rounded-xl transition-shadow ' +
        (isConcept ? 'w-[262px] ' : 'w-[230px] ') +
        `${stateCls} ${selectedCls}`
      }
    >
      <NodeTools id={id} onAsk={data.onAskFollowup} />
      <Handle type="target" position={Position.Top} className={HANDLE_CLS} />

      <div className={'overflow-hidden rounded-xl border bg-[var(--canvas-node)] ' + innerBorder}>
        {/* 标题行：核心概念为钴蓝淡底标题栏（与白卡身分隔）；仅此处触发展开/收起 */}
        <button
          type="button"
          onClick={e => { e.stopPropagation(); data.onToggleExpand?.(id); }}
          className={
            'nodrag flex w-full items-center gap-2 px-3 py-2 text-left ' +
            (isConcept ? 'bg-[var(--canvas-accent-tint)] border-b border-[var(--canvas-node-bd)]' : '')
          }
        >
          {isConcept && <span className="h-2 w-2 flex-none rounded-full bg-[var(--canvas-accent)]" />}
          <span className={'flex-1 text-[13px] font-semibold leading-snug ' + (isConcept ? 'text-[var(--canvas-accent-title)]' : 'text-[var(--canvas-title)]')}>{data.label}</span>
          <ChevronRight className={`h-3.5 w-3.5 flex-none text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`} />
        </button>

        {/* 折叠态：一行摘要（至多 3 行，与 estimateCollapsedSize 估高一致） */}
        {!expanded && detail.summary && (
          <p className="px-3 pt-2 pb-2.5 text-xs leading-relaxed text-[var(--canvas-sum)] line-clamp-3">{detail.summary}</p>
        )}

        {/* 展开态：5 积木分区（分区间细线分隔） + 来自对话溯源入口（整行带顶边） */}
        {expanded && (
          <>
            <div className="divide-y divide-[var(--canvas-rule)] px-3 pb-1">
              {detail.sections.map((s, i) => <SectionBlock key={i} section={s} />)}
            </div>
            {data.hasSource && (
              <button
                type="button"
                onClick={e => { e.stopPropagation(); data.onJumpToSource?.(id); }}
                className="nodrag flex w-full items-center gap-1.5 border-t border-[var(--canvas-node-bd)] px-3 py-2.5 text-[11px] text-[var(--canvas-sum)] transition-colors hover:text-[var(--canvas-accent-title)]"
              >
                <MessageSquareText className="h-3.5 w-3.5" /> 来自对话
                <ChevronRight className="ml-auto h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>

      <Handle type="source" position={Position.Bottom} className={HANDLE_CLS} />
    </div>
  );
}
