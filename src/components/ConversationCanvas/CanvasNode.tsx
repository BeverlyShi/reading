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
import { ChevronRight, CornerDownRight, MessageSquareText } from 'lucide-react';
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
  '!w-2 !h-2 !bg-muted-foreground/30 !border !border-background transition-all ' +
  'group-hover:!w-3 group-hover:!h-3 group-hover:!bg-primary hover:!w-3.5 hover:!h-3.5 hover:!bg-primary';

// 5 积木类型标签：名称 + 一组 Tailwind 命名色（带 dark 变体，非硬编码 hex）
const TYPE_META: Record<Section['type'], { tag: string; cls: string }> = {
  text:     { tag: '文本',   cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300' },
  list:     { tag: '清单',   cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  table:    { tag: '对比表', cls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300' },
  timeline: { tag: '时间线', cls: 'bg-teal-500/15 text-teal-600 dark:text-teal-300' },
  quote:    { tag: '引用',   cls: 'bg-orange-500/15 text-orange-700 dark:text-orange-300' },
};

function SectionBody({ section }: { section: Section }) {
  switch (section.type) {
    case 'text':
      return <p className="leading-relaxed text-foreground/90 whitespace-pre-wrap">{section.body}</p>;
    case 'list':
      return (
        <ul className="list-disc pl-4 leading-relaxed text-foreground/90 marker:text-muted-foreground">
          {section.items.map((it, i) => <li key={i}>{it}</li>)}
        </ul>
      );
    case 'table':
      return (
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr>
              {section.headers.map((h, i) => (
                <th key={i} className="border border-border bg-muted px-1.5 py-1 text-left font-semibold text-foreground/80">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section.rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci} className="border border-border px-1.5 py-1 text-foreground/90">{c}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    case 'timeline':
      return (
        <div className="relative flex flex-col gap-1.5 pl-3 before:absolute before:left-[3px] before:top-1 before:bottom-1 before:w-px before:bg-border">
          {section.items.map((it, i) => (
            <div
              key={i}
              className="relative text-[11px] leading-snug before:absolute before:-left-[10px] before:top-1 before:h-1.5 before:w-1.5 before:rounded-full before:bg-primary before:ring-2 before:ring-card"
            >
              <span className="mr-1 font-semibold text-foreground">{it.time}</span>
              <span className="text-foreground/80">{it.label}</span>
            </div>
          ))}
        </div>
      );
    case 'quote':
      return (
        <div className="rounded-r border-l-2 border-primary/50 bg-muted px-2.5 py-1.5">
          <p className="italic leading-relaxed text-foreground/85 whitespace-pre-wrap">{section.body}</p>
          {section.source && <div className="mt-1 text-[10px] text-muted-foreground">— {section.source}</div>}
        </div>
      );
  }
}

function SectionBlock({ section }: { section: Section }) {
  const meta = TYPE_META[section.type];
  return (
    <div className="text-xs">
      <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-foreground/80">
        {section.title && <span>{section.title}</span>}
        <span className={`rounded px-1 py-px text-[9px] font-medium ${meta.cls}`}>{meta.tag}</span>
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

export function CanvasNodeComp({ id, data }: NodeProps<CanvasRFNode>) {
  const detail = data.detail;

  // 旧节点（无 detail）→ 小标签回退，向后兼容
  if (!detail) {
    return (
      <div className="group relative w-28 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground shadow-sm">
        <NodeTools id={id} onAsk={data.onAskFollowup} />
        <Handle type="target" position={Position.Top} className={HANDLE_CLS} />
        <span className="block truncate" title={data.label}>{data.label}</span>
        <Handle type="source" position={Position.Bottom} className={HANDLE_CLS} />
      </div>
    );
  }

  const expanded = !!data.expanded;
  const isConcept = detail.role === 'concept';

  return (
    <div
      className={
        'group relative rounded-xl border bg-card text-foreground transition-shadow ' +
        (isConcept ? 'w-[262px] ' : 'w-[230px] ') +
        (expanded ? 'border-primary/40 shadow-lg' : 'border-border shadow-sm hover:border-border/80')
      }
    >
      <NodeTools id={id} onAsk={data.onAskFollowup} />
      <Handle type="target" position={Position.Top} className={HANDLE_CLS} />

      {/* 标题行：仅此处触发展开/收起（nodrag 避免触发拖拽；stopPropagation 阻断节点点击冒泡） */}
      <button
        type="button"
        onClick={e => { e.stopPropagation(); data.onToggleExpand?.(id); }}
        className="nodrag flex w-full items-center gap-2 px-3 py-2 text-left"
      >
        {isConcept && <span className="h-2 w-2 flex-none rounded-full bg-primary" />}
        <span className="flex-1 text-[13px] font-semibold leading-snug">{data.label}</span>
        <span className="flex-none rounded border border-border px-1 text-[10px] text-muted-foreground">
          {isConcept ? '核心概念' : '节点'}
        </span>
        <ChevronRight className={`h-3.5 w-3.5 flex-none text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`} />
      </button>

      {/* 折叠态：一行摘要（至多 3 行，与 estimateCollapsedSize 估高一致） */}
      {!expanded && detail.summary && (
        <p className="px-3 pb-2.5 text-xs leading-relaxed text-muted-foreground line-clamp-3">{detail.summary}</p>
      )}

      {/* 展开态：5 积木分区 + 来自对话溯源入口 */}
      {expanded && (
        <div className="flex flex-col gap-2.5 px-3 pb-3">
          {detail.sections.map((s, i) => <SectionBlock key={i} section={s} />)}
          {data.hasSource && (
            <button
              type="button"
              onClick={e => { e.stopPropagation(); data.onJumpToSource?.(id); }}
              className="nodrag mt-0.5 flex items-center gap-1 self-start text-[11px] text-muted-foreground transition-colors hover:text-foreground"
            >
              <MessageSquareText className="h-3 w-3" /> 来自对话
              <ChevronRight className="h-3 w-3" />
            </button>
          )}
        </div>
      )}

      <Handle type="source" position={Position.Bottom} className={HANDLE_CLS} />
    </div>
  );
}
