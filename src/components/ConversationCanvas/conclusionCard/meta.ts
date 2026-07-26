/**
 * ConclusionCard 静态元数据：布局尺寸估算 + 版式标签。
 * 从 ConclusionCardNode.tsx 拆出。estimateCardSize 喂给 islandLayout 的 boxSizeOf；ARCH_LABEL 各渲染层共用。
 */
import type { CanvasArchetype } from '@/services/canvasService';

// ── 布局尺寸估算（喂给 islandLayout 的 boxSizeOf，保证卡不与邻居重叠）──
const CARD_W = 340;
const CARD_W_WIDE = 392; // 对比式两栏更宽
const HEAD_H = 104;       // 主题 + 结论
const ITEM_H = 60;        // 单条要点高度估算
const FOOT_H = 32;        // 展开态卡底「看原文」一行（BEV-294 / PR1）

export function estimateCardSize(archetype: CanvasArchetype, itemCount: number, expanded = true): { w: number; h: number } {
  const w = archetype === 'contrast' ? CARD_W_WIDE : CARD_W;
  // 折叠态：只有头部 + 结论，没有正文 → 紧凑高度，岛因此变短。
  if (!expanded) return { w, h: HEAD_H };
  const n = Math.max(itemCount, 1);
  // 各版式保守估高（宁可略高留空隙，不要偏低致重叠）；纯估算、不测量。
  switch (archetype) {
    case 'contrast':         return { w, h: HEAD_H + Math.ceil(n / 2) * ITEM_H + 56 + FOOT_H };
    case 'unit':             return { w, h: HEAD_H + 116 + FOOT_H };
    case 'metric':           return { w, h: HEAD_H + n * 44 + 16 + FOOT_H };
    case 'hierarchy':        return { w, h: HEAD_H + 30 + Math.max(n - 1, 1) * 42 + 16 + FOOT_H };
    case 'chain':            return { w, h: HEAD_H + n * ITEM_H + (n - 1) * 20 + 16 + FOOT_H };
    case 'problem_solution': return { w, h: HEAD_H + 76 + n * 46 + FOOT_H };
    default:                 return { w, h: HEAD_H + n * ITEM_H + 24 + FOOT_H }; // points
  }
}

export const ARCH_LABEL: Record<CanvasArchetype, string> = {
  points: '要点式', chain: '链路式', contrast: '对比式', unit: '单元式',
  // problem_solution / hierarchy：只读遗留版式（BEV-294 / PR2 起不再生成，存量卡照常渲染）
  problem_solution: '问题 → 方案', metric: '指标卡', hierarchy: '分类层级卡',
  // BEV-297：统一卡片模型哨兵——'card' 簇不走本渲染器（成员节点渲 CanvasNode），此标签仅补全类型
  card: '卡片',
};
