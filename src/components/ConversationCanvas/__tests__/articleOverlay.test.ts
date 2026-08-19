/**
 * articleOverlay.test.ts — 产出物叠加层装配单测（生成文章 批次C）
 *
 * 验收：
 * 1. 整纲产出物的框 = 全部岛的包围盒 + padding；单章只圈对应那个岛；
 * 2. 产出物节点挂在框底边下方、水平居中；
 * 3. 边的 source/target 与框/节点的 id、handle 严格配对（配不上 React Flow 会静默丢边）；
 * 4. 章节已被删的退化路径：不画框不画线，节点挂到全岛包围盒下方并依次错开；
 * 5. 没有产出物 / 没有岛 → 空输出。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasArticle } from '../../../services/canvas/types';
import type { IslandBox } from '../canvasIslands';
import {
  ARTICLE_FRAME_PAD, ARTICLE_NODE_GAP, ARTICLE_NODE_W,
  articleNodeId, buildArticleOverlay, frameNodeId,
} from '../articleOverlay';

function art(id: string, islandId: string, extra: Partial<CanvasArticle> = {}): CanvasArticle {
  return {
    id, topicId: 'p1', islandId, title: islandId || '整份大纲', content: '',
    status: 'done', instruction: '', createdAt: 0, updatedAt: 0, ...extra,
  };
}

// 两个岛：i1 在左上（0,0,200x100），i2 在右下（300,200,100x100）
// → 全岛包围盒 = (0,0,400x300)
const boxes: IslandBox[] = [
  { id: 'i1', title: '第一章', x: 0, y: 0, w: 200, h: 100 },
  { id: 'i2', title: '第二章', x: 300, y: 200, w: 100, h: 100 },
];

describe('buildArticleOverlay · 范围框', () => {
  it('整纲：框 = 全部岛的包围盒外扩 padding', () => {
    const { nodes } = buildArticleOverlay([art('a1', '')], boxes);
    const frame = nodes.find(n => n.type === 'articleScopeFrame')!;
    expect(frame.id).toBe(frameNodeId('a1'));
    expect(frame.position).toEqual({ x: -ARTICLE_FRAME_PAD, y: -ARTICLE_FRAME_PAD });
    expect(frame.style).toMatchObject({
      width: 400 + ARTICLE_FRAME_PAD * 2,
      height: 300 + ARTICLE_FRAME_PAD * 2,
    });
  });

  it('单章：框只包对应那个岛', () => {
    const { nodes } = buildArticleOverlay([art('a2', 'i2')], boxes);
    const frame = nodes.find(n => n.type === 'articleScopeFrame')!;
    expect(frame.position).toEqual({ x: 300 - ARTICLE_FRAME_PAD, y: 200 - ARTICLE_FRAME_PAD });
    expect(frame.style).toMatchObject({
      width: 100 + ARTICLE_FRAME_PAD * 2,
      height: 100 + ARTICLE_FRAME_PAD * 2,
    });
  });
});

describe('buildArticleOverlay · 产出物节点', () => {
  it('挂在框底边下方 ARTICLE_NODE_GAP 处、水平居中于框', () => {
    const { nodes } = buildArticleOverlay([art('a2', 'i2')], boxes);
    const frame = nodes.find(n => n.type === 'articleScopeFrame')!;
    const node = nodes.find(n => n.type === 'articleNode')!;
    const frameW = frame.style!.width as number;
    const frameH = frame.style!.height as number;
    expect(node.position.x).toBe(frame.position.x + frameW / 2 - ARTICLE_NODE_W / 2);
    expect(node.position.y).toBe(frame.position.y + frameH + ARTICLE_NODE_GAP);
  });

  it('带范围小字与状态：整纲说「整份大纲」，单章说章名', () => {
    const { nodes } = buildArticleOverlay(
      [art('a1', ''), art('a2', 'i2', { title: '第二章', status: 'generating' })],
      boxes,
    );
    const byId = new Map(nodes.map(n => [n.id, n]));
    expect(byId.get(articleNodeId('a1'))!.data).toMatchObject({ scopeLabel: '来源：整份大纲' });
    expect(byId.get(articleNodeId('a2'))!.data).toMatchObject({
      scopeLabel: '来源：第二章', status: 'generating', articleId: 'a2',
    });
  });
});

describe('buildArticleOverlay · 连线', () => {
  it('source/target 与框/节点的 id、handle 严格配对', () => {
    const { nodes, edges } = buildArticleOverlay([art('a1', ''), art('a2', 'i1')], boxes);
    const ids = new Set(nodes.map(n => n.id));
    expect(edges).toHaveLength(2);
    for (const e of edges) {
      expect(ids.has(e.source)).toBe(true);
      expect(ids.has(e.target)).toBe(true);
      expect(e.sourceHandle).toBe('s-bottom');
      expect(e.targetHandle).toBe('t-top');
    }
    expect(edges.map(e => [e.source, e.target])).toEqual([
      [frameNodeId('a1'), articleNodeId('a1')],
      [frameNodeId('a2'), articleNodeId('a2')],
    ]);
  });
});

describe('buildArticleOverlay · 退化与空输入', () => {
  it('章节已被删：不画框不画线，节点退到全岛包围盒下方并依次错开', () => {
    const { nodes, edges } = buildArticleOverlay(
      [art('x1', 'gone-1', { title: '没了的一章' }), art('x2', 'gone-2')],
      boxes,
    );
    expect(edges).toHaveLength(0);
    expect(nodes.every(n => n.type === 'articleNode')).toBe(true);
    const [n1, n2] = nodes;
    expect(n1.position.y).toBe(300 + ARTICLE_NODE_GAP);
    expect(n2.position.y).toBe(n1.position.y);
    expect(n2.position.x).toBeGreaterThan(n1.position.x);
    // 范围小字照常显示（章没了不代表这篇文章的来源说不清）
    expect(n1.data).toMatchObject({ scopeLabel: '来源：没了的一章' });
  });

  it('没有产出物 / 没有岛 → 空输出', () => {
    expect(buildArticleOverlay([], boxes)).toEqual({ nodes: [], edges: [] });
    expect(buildArticleOverlay([art('a1', '')], [])).toEqual({ nodes: [], edges: [] });
  });
});
