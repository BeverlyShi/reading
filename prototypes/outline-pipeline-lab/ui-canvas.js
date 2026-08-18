/**
 * ui-canvas.js — 右栏画布投影（只读）
 *
 * 岛 = 一个圆角容器；岛内按树层级纵向排卡，父子之间用 SVG 折线连。
 * 卡片只显示标题 + 块角色徽标行（不展开内容）——投影不承担阅读内容的职责。
 * 布局是最朴素的递归：先算子树宽度，再把父卡居中在子树上方。
 */

import { el, clear } from './dom.js';
import { childrenOf, rootsOf, ROLE_LABEL } from './outline-ops.js';

const CARD_W = 172;
const GAP_X = 14;
const GAP_Y = 30;
const CHARS_PER_LINE = 13;
const SVG_NS = 'http://www.w3.org/2000/svg';

function cardHeight(node) {
  const lines = Math.max(1, Math.ceil(node.title.length / CHARS_PER_LINE));
  return 12 + lines * 17 + (node.blocks.length > 0 ? 20 : 0);
}

/** 递归排布：返回 { width, boxes, edges } */
function layout(outline, node, left, top) {
  const kids = childrenOf(outline, node.id);
  const h = cardHeight(node);
  if (kids.length === 0) {
    return {
      width: CARD_W,
      boxes: [{ node, x: left, y: top, w: CARD_W, h }],
      edges: [],
    };
  }

  const childTop = top + h + GAP_Y;
  let cursor = left;
  const subs = kids.map(k => {
    const sub = layout(outline, k, cursor, childTop);
    cursor += sub.width + GAP_X;
    return sub;
  });
  const childrenWidth = cursor - GAP_X - left;
  const width = Math.max(CARD_W, childrenWidth);

  // 子树比父卡窄时把子树整体右移居中
  let shift = 0;
  if (childrenWidth < CARD_W) {
    shift = (CARD_W - childrenWidth) / 2;
    subs.forEach(s => {
      s.boxes.forEach(b => { b.x += shift; });
      s.edges.forEach(e => { e.x1 += shift; e.x2 += shift; });
    });
  }
  const selfX = left + (width - CARD_W) / 2;

  const boxes = [{ node, x: selfX, y: top, w: CARD_W, h }];
  const edges = [];
  subs.forEach(s => {
    boxes.push(...s.boxes);
    edges.push(...s.edges);
    const head = s.boxes[0];
    edges.push({
      x1: selfX + CARD_W / 2, y1: top + h,
      x2: head.x + head.w / 2, y2: head.y,
    });
  });
  return { width, boxes, edges };
}

function cardEl(node) {
  const tags = node.blocks.map(b =>
    el('span', { class: 'tag-role', 'data-role': b.role, text: ROLE_LABEL[b.role] || b.role })
  );
  return el('div', {
    class: `canvas-card${node.flags.isNew ? ' is-new' : ''}`,
    title: node.title,
  }, [
    el('div', { class: 'cc-title', text: node.title }),
    tags.length ? el('div', { class: 'cc-tags' }, tags) : null,
  ]);
}

function islandEl(outline, root, index) {
  const { width, boxes, edges } = layout(outline, root, 0, 0);
  const height = Math.max(...boxes.map(b => b.y + b.h));

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  edges.forEach(e => {
    const mid = e.y1 + (e.y2 - e.y1) / 2;
    const path = document.createElementNS(SVG_NS, 'polyline');
    path.setAttribute('points', `${e.x1},${e.y1} ${e.x1},${mid} ${e.x2},${mid} ${e.x2},${e.y2}`);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', '#cdd3da');
    path.setAttribute('stroke-width', '1.2');
    svg.append(path);
  });

  const stage = el('div', { class: 'canvas-stage' }, [svg]);
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  boxes.forEach(b => {
    const card = cardEl(b.node);
    card.style.left = `${b.x}px`;
    card.style.top = `${b.y}px`;
    card.style.width = `${b.w}px`;
    card.style.minHeight = `${b.h}px`;
    stage.append(card);
  });

  return el('div', { class: 'canvas-island' }, [
    el('div', { class: 'canvas-island-title', text: `岛 ${index + 1} · ${root.title}` }),
    stage,
  ]);
}

export function renderCanvas(container, outline) {
  clear(container);
  const roots = rootsOf(outline);
  if (roots.length === 0) {
    container.append(el('div', { class: 'empty-hint', text: '还没有岛。' }));
    return;
  }
  const islands = el('div', { class: 'canvas-islands' }, roots.map((r, i) => islandEl(outline, r, i)));
  container.append(el('div', { class: 'canvas-scroll' }, [islands]));
}
