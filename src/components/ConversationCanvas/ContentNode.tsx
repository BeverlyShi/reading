/**
 * ContentNode.tsx — 画布「内容节点」（BEV-190，样式定稿：方案C 封面信息卡）
 *
 * 内容节点是「阅读入口」：封面缩略 + 书名 + 作者 + 阅读进度，一眼回答「哪本书、读到哪」。
 * 「双击阅读 →」提示仅悬停时从底部进度行滑出，不再永久占一行。
 * 交互隔离（BEV-190 P0-1 决策）：
 *  - 不参与框选成簇（selectable=false 由画布层设置）
 *  - 不参与连线（本组件不渲染任何 Handle，连线无处可接）
 *  - 双击 → 打开右侧阅读面板（由画布层 onNodeDoubleClick 分发）
 */

import { memo } from 'react';
import { Video } from 'lucide-react';
import type { Node, NodeProps } from '@xyflow/react';
import { getPlaceholderColor } from '@/lib/cover';

export interface ContentNodeData {
  /** 书名（节点 label） */
  title: string;
  author?: string;
  /** 内容格式：epub=书、pdf=文档、article=网页、transcript=视频/音频（决定封面占位） */
  format?: string;
  /** 封面图（base64 / url）；缺省用书名色块占位 */
  coverData?: string;
  /** 阅读进度 0-100；0/缺省显示「未读」 */
  progressPercent?: number;
  /** 阅读面板当前打开的就是这本 → 选中态描边 + 进度高亮 */
  selected?: boolean;
  /** BEV-232：这本书的概念节点是否已并入主题画布（决定按钮文案） */
  included?: boolean;
  /** BEV-232：并入/收起切换（仅 project 镜头内容节点提供）。点按钮触发，不可触发拖动/双击阅读。 */
  onToggleInclude?: () => void;
  [key: string]: unknown;
}
export type ContentRFNode = Node<ContentNodeData, 'contentNode'>;

function ContentNodeCompInner({ data }: NodeProps<ContentRFNode>) {
  const pct = Math.round(data.progressPercent ?? 0);
  const isTranscript = data.format === 'transcript';
  return (
    <div
      className={
        // BEV-226：与概念卡统一用 --canvas-* token（底色/描边/阴影），在冷灰画布上一致地「浮起」；
        // 去掉早期硬编码的紫色投影，选中态走画布蓝。
        'group/cn w-[208px] rounded-xl border bg-[var(--canvas-node)] overflow-hidden cursor-pointer select-none ' +
        'transition-all duration-150 hover:-translate-y-px ' +
        (data.selected
          ? 'border-[var(--canvas-accent)] ring-1 ring-[var(--canvas-accent)] shadow-[var(--canvas-shadow-lg)]'
          : 'border-[var(--canvas-node-bd)] shadow-[var(--canvas-shadow)] hover:border-[var(--canvas-accent)]/40 hover:shadow-[var(--canvas-shadow-lg)]')
      }
      title="双击打开阅读"
    >
      {/* 封面缩略 + 书名/作者 */}
      <div className="flex gap-2.5 px-3 pt-2.5 pb-2">
        <div
          className="w-[34px] h-12 rounded-[5px] shrink-0 overflow-hidden flex items-center justify-center shadow-[inset_-2px_0_4px_rgba(0,0,0,0.25)]"
          style={
            data.coverData ? undefined
            : isTranscript ? { backgroundColor: '#0d9488' }
            : { backgroundColor: getPlaceholderColor(data.title) }
          }
        >
          {data.coverData ? (
            <img src={data.coverData} alt="" className="w-full h-full object-cover" />
          ) : isTranscript ? (
            <Video className="w-4 h-4 text-white" />
          ) : (
            <span className="text-white text-[13px] font-bold select-none">{data.title[0]}</span>
          )}
        </div>
        <div className="min-w-0 pt-px">
          <div className="text-[12.5px] font-[650] tracking-[-0.01em] leading-[1.3] text-foreground line-clamp-2">
            {data.title}
          </div>
          {data.author && (
            <div className="mt-[3px] text-[10.5px] text-muted-foreground truncate">{data.author}</div>
          )}
        </div>
      </div>
      {/* 进度行：进度条 + 百分比；悬停滑出「双击阅读 →」 */}
      <div className="flex items-center gap-2 px-3 pb-2.5">
        <div className="flex-1 h-[3px] rounded-full bg-muted overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--canvas-accent)]"
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className={
          'text-[10px] tabular-nums ' +
          (data.selected ? 'text-[var(--canvas-accent)] font-bold' : 'text-muted-foreground/70')
        }>
          {pct > 0 ? `${pct}%` : '未读'}
        </span>
        <span className="text-[10px] font-semibold text-[var(--canvas-accent)] whitespace-nowrap max-w-0 opacity-0 overflow-hidden transition-all duration-200 group-hover/cn:max-w-[90px] group-hover/cn:opacity-100">
          双击阅读 →
        </span>
      </div>
      {/* BEV-232：并入/收起这本书的概念节点。nodrag + stopPropagation：点按钮不拖卡、不误触双击阅读 */}
      {data.onToggleInclude && (
        <div className="px-3 pb-2.5 -mt-0.5">
          <button
            type="button"
            className={
              'nodrag w-full rounded-md py-1 text-[10.5px] font-semibold select-none transition ' +
              (data.included
                ? 'bg-[var(--canvas-accent)]/12 text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/20'
                : 'border border-[var(--canvas-accent)]/70 text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent)]/10')
            }
            title={data.included ? '把这本书的节点从主题画布收起' : '把这本书的节点并入主题画布'}
            onClick={e => { e.stopPropagation(); data.onToggleInclude?.(); }}
            onDoubleClick={e => e.stopPropagation()}
          >
            {data.included ? '✓ 已并入 · 收起' : '＋ 并入画布'}
          </button>
        </div>
      )}
    </div>
  );
}

export const ContentNodeComp = memo(
  ContentNodeCompInner,
  (a, b) => a.id === b.id && a.data === b.data,
);
