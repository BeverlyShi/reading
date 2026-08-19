/**
 * articleOverlay.ts — 产出物（生成文章）在画布上的叠加层装配（生成文章 批次C）
 *
 * 一律「框 → 线 → 节点」：虚线范围框圈住入选的章节岛（整纲 = 一个大框包住全部岛，
 * 单章 = 圈对应那个岛），一条虚线从框底边中点垂下来，接住挂在框下方的产出物节点。
 * 用户一眼看得出这篇文章是从哪几块内容长出来的——这是产出物与孤零零一张卡的区别。
 *
 * 纯函数、零 Hook（同 canvasSpineAssembly 的做法）：输入是产出物列表 + 岛矩形，
 * 输出 React Flow 的节点/边对象，可单测。
 */

import type { Node, Edge } from '@xyflow/react';
import type { CanvasArticle } from '@/services/canvas/types';
import type { IslandBox } from './canvasIslands';

/** 范围框相对岛矩形的外扩量（四周）。 */
export const ARTICLE_FRAME_PAD = 14;
/** 产出物节点宽度（与画布卡片体系同一套栏宽口径）。 */
export const ARTICLE_NODE_W = 248;
/** 框底边到产出物节点顶边的垂直距离（连线的长度）。 */
export const ARTICLE_NODE_GAP = 64;
/** 退化节点（范围章节已被删）横排时的水平间隔。 */
const ORPHAN_GAP = 24;

interface Rect { x: number; y: number; w: number; h: number }

/** 一组矩形的包围盒（调用方保证非空）。 */
function boundingBox(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map(b => b.x));
  const y = Math.min(...boxes.map(b => b.y));
  const right = Math.max(...boxes.map(b => b.x + b.w));
  const bottom = Math.max(...boxes.map(b => b.y + b.h));
  return { x, y, w: right - x, h: bottom - y };
}

function pad(rect: Rect): Rect {
  return {
    x: rect.x - ARTICLE_FRAME_PAD,
    y: rect.y - ARTICLE_FRAME_PAD,
    w: rect.w + ARTICLE_FRAME_PAD * 2,
    h: rect.h + ARTICLE_FRAME_PAD * 2,
  };
}

/** 范围小字：整纲说「整份大纲」，单章说章名（title 存的就是章名）。 */
export function scopeLabelOf(article: CanvasArticle): string {
  return article.islandId ? `来源：${article.title}` : '来源：整份大纲';
}

export function frameNodeId(articleId: string): string {
  return `article-frame:${articleId}`;
}

export function articleNodeId(articleId: string): string {
  return `article:${articleId}`;
}

/**
 * 装配叠加层。
 *
 * @param articles    本主题的全部产出物（loadArticles 的顺序 = created_at 升序）
 * @param islandBoxes 当前岛布局的岛矩形（islandLayout.islands）
 *
 * 岛一个都没有时返回空：框线节点全靠岛矩形定位，没有锚点就没有可信的落点。
 */
export function buildArticleOverlay(
  articles: CanvasArticle[],
  islandBoxes: IslandBox[],
): { nodes: Node[]; edges: Edge[] } {
  if (articles.length === 0 || islandBoxes.length === 0) return { nodes: [], edges: [] };

  const boxById = new Map(islandBoxes.map(b => [b.id, b]));
  const allBox = boundingBox(islandBoxes);

  const nodes: Node[] = [];
  const edges: Edge[] = [];
  // 退化节点（对应章节已被删）没有框可挂，依次横排错开，避免叠成一摞
  let orphanIndex = 0;

  for (const article of articles) {
    const island = article.islandId ? boxById.get(article.islandId) : null;
    const orphaned = !!article.islandId && !island;

    // 本期不做多篇之间的避让：单章框下方的位置有可能与整纲节点撞上。用户可接受
    //（重叠的两张卡都点得开），真要避让得引入全局排位，代价远大于收益。
    let nodeX: number;
    let nodeY: number;
    if (orphaned) {
      nodeX = allBox.x + allBox.w / 2 - ARTICLE_NODE_W / 2 + orphanIndex * (ARTICLE_NODE_W + ORPHAN_GAP);
      nodeY = allBox.y + allBox.h + ARTICLE_NODE_GAP;
      orphanIndex += 1;
    } else {
      const frame = pad(island ?? allBox);
      nodes.push({
        id: frameNodeId(article.id),
        type: 'articleScopeFrame',
        position: { x: frame.x, y: frame.y },
        style: { width: frame.w, height: frame.h },
        draggable: false, selectable: false, focusable: false, deletable: false,
        // 与岛底板同层：框只有一圈虚线、无底色且 pointer-events:none，压不住岛的任何交互
        zIndex: 0,
        data: { articleId: article.id },
      });
      nodeX = frame.x + frame.w / 2 - ARTICLE_NODE_W / 2;
      nodeY = frame.y + frame.h + ARTICLE_NODE_GAP;
      edges.push({
        id: `article-edge:${article.id}`,
        source: frameNodeId(article.id),
        sourceHandle: 's-bottom',
        target: articleNodeId(article.id),
        targetHandle: 't-top',
        selectable: false, focusable: false, deletable: false,
        style: { stroke: 'var(--canvas-edge)', strokeWidth: 1.5, strokeDasharray: '6 5' },
        zIndex: 0,
        data: { articleId: article.id },
      });
    }

    nodes.push({
      id: articleNodeId(article.id),
      type: 'articleNode',
      position: { x: nodeX, y: nodeY },
      style: { width: ARTICLE_NODE_W },
      draggable: false, selectable: false,
      zIndex: 3,
      data: {
        articleId: article.id,
        title: article.title,
        status: article.status,
        scopeLabel: scopeLabelOf(article),
      },
    });
  }

  return { nodes, edges };
}
