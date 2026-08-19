/**
 * ArticleScopeFrameNode.tsx — 产出物的范围框（生成文章 批次C）
 *
 * 一圈虚线，圈住这篇文章取材的章节岛（整纲则包住全部岛）。只是一层视觉说明，
 * 所以本体 pointer-events:none —— 不拦画布平移、不挡框内岛与卡片的任何点击。
 * 底边中点挂一个隐形 source 把手承载往下的连线（不挂 RF 会静默丢边）。
 */

import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';

function ArticleScopeFrameInner() {
  return (
    <div
      className="pointer-events-none h-full w-full rounded-[24px]"
      style={{
        border: '1.5px dashed color-mix(in srgb, var(--canvas-edge) 70%, transparent)',
      }}
    >
      <Handle
        id="s-bottom"
        type="source"
        position={Position.Bottom}
        className="!h-1.5 !w-1.5 !min-h-0 !min-w-0 !border-0 !bg-transparent !opacity-0"
      />
    </div>
  );
}

export const ArticleScopeFrameNodeComp = memo(ArticleScopeFrameInner);
