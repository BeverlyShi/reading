/**
 * canvas/templateSamples.ts — 三个预设模板（画布布局模板 · 批 1）
 *
 * 来自 `产品重构/demo/画布布局模板-demo.html` 的 PRESETS，搬过来时按真实契约收口：
 *   · 卡片尺寸不再由模板拍脑袋，一律取 region.cardW/cardH/titleH/dotSize；
 *   · 颜色只用 `--canvas-*` token（皮肤文档的 :root 由宿主注入），不写裸色号；
 *   · 树模型 depth >= 2 默认只露标题，免得深层节点把区域撑成几千像素高。
 *
 * 这三段同时是引擎测试的正例：改了它们，templateEngine.test.ts 会跟着说话。
 */
import type { SlotModel } from './templateEngine';

export interface TemplateSample {
  key: 'timeline' | 'tree' | 'grid';
  name: string;
  slotModel: SlotModel;
  source: string;
}

const TIMELINE = `({
  name: '时间轴',
  slotModel: 'list',
  params: {
    spacing:   { type: 'number',  label: '站距',     min: 200, max: 900, step: 20, value: 520 },
    zigzag:    { type: 'boolean', label: '左右交错', value: true },
    lineWidth: { type: 'number',  label: '线宽',     min: 1, max: 8, step: 1, value: 2 }
  },
  region: { w: 980, h: 1200 },
  initialSlots: [
    { label: '一周后' }, { label: '两周后' }, { label: '一个月后' }, { label: '半年后' }
  ],

  // 骨架：沿一条竖线分站，可左右交错
  layout: function (slots, p, region) {
    var cx = 460, gap = 46, top = 70;
    var placements = [], dots = [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      var w = s.reveal === 'dot' ? region.dotSize : region.cardW;
      var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
      var right = p.zigzag ? (i % 2 === 0) : true;
      var y = top + i * p.spacing;
      placements.push({
        slotId: s.id,
        x: right ? cx + gap : cx - gap - w,
        y: y, w: w, h: h,
        side: right ? 'right' : 'left'
      });
      dots.push({ x: cx, y: y + 22 });
    }
    var lastY = placements.length ? placements[placements.length - 1].y : top;
    return {
      placements: placements,
      extras: { cx: cx, dots: dots, y0: top - 34, y1: lastY + 74 }
    };
  },

  // 皮肤：一条竖线 + 每站一个实心圆点
  skin: function (slots, placements, p, region, ex) {
    var s = '<svg width="' + region.w + '" height="' + region.h + '" style="position:absolute;left:0;top:0">';
    s += '<line x1="' + ex.cx + '" y1="' + ex.y0 + '" x2="' + ex.cx + '" y2="' + ex.y1 + '"';
    s += ' style="stroke:var(--canvas-edge);stroke-width:' + p.lineWidth + ';stroke-linecap:round"/>';
    for (var i = 0; i < ex.dots.length; i++) {
      var d = ex.dots[i];
      s += '<circle cx="' + d.x + '" cy="' + d.y + '" r="10" style="fill:var(--canvas-node);stroke:var(--canvas-edge);stroke-width:' + p.lineWidth + '"/>';
      s += '<circle cx="' + d.x + '" cy="' + d.y + '" r="4.5" style="fill:var(--canvas-accent)"/>';
    }
    return s + '</svg>';
  },

  // 卡片外衣：站名胶囊，钉在卡片左上角上方
  chrome: function (slot, pl, i) {
    var txt = slot.label || ('第 ' + (i + 1) + ' 站');
    var align = pl.side === 'left' ? 'right' : 'left';
    var css = 'display:inline-block;padding:2px 10px;border-radius:999px;'
      + 'background:var(--canvas-accent-tint);color:var(--canvas-accent);'
      + 'font-size:11px;font-weight:600;letter-spacing:0.04em';
    return '<div style="text-align:' + align + ';transform:translateY(-26px)">'
      + '<span style="' + css + '">' + txt + '</span></div>';
  },

  // 第二呈现区：按顺序列出每站的卡片标题
  secondary: function (slots) {
    var s = '<ol>';
    for (var i = 0; i < slots.length; i++) {
      var t = slots[i].title;
      s += '<li>' + (t ? t : '<span style="opacity:.55">（' + (slots[i].label || '空槽位') + '）</span>') + '</li>';
    }
    return s + '</ol>';
  }
})`;

const TREE = `({
  name: '大纲树',
  slotModel: 'tree',
  params: {
    levelGap:   { type: 'number', label: '层距',     min: 400, max: 800, step: 10, value: 460 },
    siblingGap: { type: 'number', label: '兄弟间距', min: 20,  max: 160, step: 4,  value: 44 },
    curve:      { type: 'number', label: '连线曲率', min: 0,   max: 1,   step: 0.05, value: 0.55 }
  },
  region: { w: 1400, h: 900 },
  initialSlots: [
    { label: '《掌控习惯》读书笔记', children: [
      { label: '第一章 · 微小改变', children: [
        { label: '1% 的复利' }, { label: '结果是滞后指标' } ] },
      { label: '第二章 · 身份认同', children: [
        { label: '先改身份再改行为' }, { label: '每一次行动都是一票' } ] },
      { label: '第三章 · 四条法则', children: [
        { label: '提示要显而易见' }, { label: '奖赏要令人满足' } ] }
    ] }
  ],

  // 骨架：根在左、子树向右展开；父节点纵向居中于它的子节点
  layout: function (slots, p, region) {
    function nodeW(s) { return s.reveal === 'dot' ? region.dotSize : region.cardW; }
    function nodeH(s) {
      if (s.reveal === 'dot') return region.dotSize;
      if (s.reveal === 'title') return region.titleH;
      return region.cardH;
    }
    var kids = {};
    for (var i = 0; i < slots.length; i++) {
      var k = slots[i].parentId || 'root';
      (kids[k] = kids[k] || []).push(slots[i]);
    }
    var pos = {}, cursor = 40;
    function place(s) {
      var cs = kids[s.id] || [];
      var y;
      if (!cs.length) {
        y = cursor;
        cursor += nodeH(s) + p.siblingGap;
      } else {
        var ys = [];
        for (var j = 0; j < cs.length; j++) ys.push(place(cs[j]));
        var c0 = ys[0] + nodeH(cs[0]) / 2;
        var c1 = ys[ys.length - 1] + nodeH(cs[cs.length - 1]) / 2;
        y = (c0 + c1) / 2 - nodeH(s) / 2;
        // 父节点比整棵子树还高时会压到下一个兄弟头上，把游标推到它下面
        if (y + nodeH(s) + p.siblingGap > cursor) cursor = y + nodeH(s) + p.siblingGap;
      }
      if (y < 40) y = 40;
      pos[s.id] = y;
      return y;
    }
    var roots = kids['root'] || [];
    for (var r = 0; r < roots.length; r++) place(roots[r]);

    var placements = [], byId = {};
    for (var m = 0; m < slots.length; m++) {
      var s2 = slots[m];
      var pl = {
        slotId: s2.id,
        x: 40 + s2.depth * p.levelGap,
        y: Math.round(pos[s2.id] || 40),
        w: nodeW(s2), h: nodeH(s2)
      };
      placements.push(pl); byId[s2.id] = pl;
    }
    var edges = [];
    for (var n = 0; n < slots.length; n++) {
      var c = slots[n]; if (!c.parentId) continue;
      var a = byId[c.parentId], b = byId[c.id];
      if (!a || !b) continue;
      edges.push({ x1: a.x + a.w, y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 });
    }
    return { placements: placements, extras: { edges: edges } };
  },

  // 皮肤：贝塞尔曲线连线
  skin: function (slots, placements, p, region, ex) {
    var s = '<svg width="' + region.w + '" height="' + region.h + '" style="position:absolute;left:0;top:0">';
    for (var i = 0; i < ex.edges.length; i++) {
      var e = ex.edges[i];
      var c = (e.x2 - e.x1) * p.curve;
      s += '<path d="M' + e.x1 + ' ' + e.y1 + ' C' + (e.x1 + c) + ' ' + e.y1 + ', ' + (e.x2 - c) + ' ' + e.y2 + ', ' + e.x2 + ' ' + e.y2 + '"';
      s += ' style="fill:none;stroke:var(--canvas-edge);stroke-width:1.8"/>';
      s += '<circle cx="' + e.x1 + '" cy="' + e.y1 + '" r="3" style="fill:var(--canvas-edge)"/>';
    }
    return s + '</svg>';
  },

  // 卡片外衣：节点标签小徽标
  chrome: function (slot, pl, i) {
    var txt = slot.label || '未命名节点';
    if (slot.collapsed) txt += ' ▸';
    var css = 'display:inline-block;padding:2px 10px;border-radius:999px;'
      + 'background:var(--canvas-chip-bg);color:var(--canvas-chip-tx);'
      + 'font-size:11px;font-weight:600';
    return '<div style="transform:translateY(-26px)"><span style="' + css + '">' + txt + '</span></div>';
  },

  // 露出程度：越深露得越少
  reveal: function (slot) { return slot.depth >= 2 ? 'title' : 'full'; }
})`;

const GRID = `({
  name: '四象限',
  slotModel: 'grid',
  params: {
    cellW: { type: 'number', label: '格宽', min: 440, max: 1200, step: 20, value: 460 },
    cellH: { type: 'number', label: '格高', min: 300, max: 1200, step: 20, value: 580 },
    axisX: { type: 'text', label: '横轴标题', value: '紧急 →' },
    axisY: { type: 'text', label: '纵轴标题', value: '重要 ↑' },
    q00:   { type: 'text', label: '左上象限', value: '重要 · 不紧急' },
    q01:   { type: 'text', label: '右上象限', value: '重要 · 紧急' },
    q10:   { type: 'text', label: '左下象限', value: '不重要 · 不紧急' },
    q11:   { type: 'text', label: '右下象限', value: '不重要 · 紧急' }
  },
  region: { w: 1080, h: 1320 },
  initialSlots: [
    { cell: { row: 0, col: 0 } }, { cell: { row: 0, col: 1 } },
    { cell: { row: 1, col: 0 } }, { cell: { row: 1, col: 1 } }
  ],

  // 骨架：每格内卡片从左上开始流式排，排不下就换行
  layout: function (slots, p, region) {
    var left = 74, top = 66, pad = 16;
    var perRow = Math.max(1, Math.floor((p.cellW - pad) / (region.cardW + pad)));
    var rowStep = region.cardH + pad;
    var used = {}, placements = [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      var c = s.cell || { row: 0, col: 0 };
      var key = c.row + ',' + c.col;
      var k = used[key] || 0; used[key] = k + 1;
      var w = s.reveal === 'dot' ? region.dotSize : region.cardW;
      var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
      placements.push({
        slotId: s.id,
        x: left + c.col * p.cellW + pad + (k % perRow) * (region.cardW + pad),
        y: top + c.row * p.cellH + 34 + Math.floor(k / perRow) * rowStep,
        w: w, h: h
      });
    }
    var rows = region.rows || 1, cols = region.cols || 1;
    return {
      placements: placements,
      size: { w: left + cols * p.cellW + 40, h: top + rows * p.cellH + 56 },
      extras: { left: left, top: top, cellW: p.cellW, cellH: p.cellH, rows: rows, cols: cols }
    };
  },

  // 皮肤：外框 + 中央两条轴线 + 每格象限名 + 轴标题
  skin: function (slots, placements, p, region, ex) {
    var gw = ex.cols * ex.cellW, gh = ex.rows * ex.cellH;
    var s = '<svg width="' + region.w + '" height="' + region.h + '" style="position:absolute;left:0;top:0">';
    s += '<rect x="' + ex.left + '" y="' + ex.top + '" width="' + gw + '" height="' + gh + '" rx="16"';
    s += ' style="fill:var(--canvas-node);fill-opacity:0.7;stroke:var(--canvas-node-bd);stroke-width:1.5"/>';
    var i, x, y, mid;
    for (i = 1; i < ex.cols; i++) {
      x = ex.left + i * ex.cellW;
      mid = (ex.cols === 2 && i === 1);
      s += '<line x1="' + x + '" y1="' + ex.top + '" x2="' + x + '" y2="' + (ex.top + gh) + '"';
      s += ' style="stroke:var(--canvas-' + (mid ? 'edge' : 'node-bd') + ');stroke-width:' + (mid ? 1.6 : 1) + '"/>';
    }
    for (i = 1; i < ex.rows; i++) {
      y = ex.top + i * ex.cellH;
      mid = (ex.rows === 2 && i === 1);
      s += '<line x1="' + ex.left + '" y1="' + y + '" x2="' + (ex.left + gw) + '" y2="' + y + '"';
      s += ' style="stroke:var(--canvas-' + (mid ? 'edge' : 'node-bd') + ');stroke-width:' + (mid ? 1.6 : 1) + '"/>';
    }
    var names = { '0,0': p.q00, '0,1': p.q01, '1,0': p.q10, '1,1': p.q11 };
    for (var r = 0; r < ex.rows; r++) {
      for (var c = 0; c < ex.cols; c++) {
        var nm = names[r + ',' + c] || ('第 ' + (r + 1) + ' 行 · 第 ' + (c + 1) + ' 列');
        s += '<text x="' + (ex.left + c * ex.cellW + 16) + '" y="' + (ex.top + r * ex.cellH + 26) + '"';
        s += ' style="fill:var(--canvas-sum);font-size:11.5px;font-weight:600;letter-spacing:0.08em">' + nm + '</text>';
      }
    }
    s += '<text x="' + (ex.left + gw / 2) + '" y="' + (ex.top + gh + 30) + '" text-anchor="middle"';
    s += ' style="fill:var(--canvas-title);font-size:12px;font-weight:600">' + p.axisX + '</text>';
    s += '<text x="' + (ex.left - 22) + '" y="' + (ex.top + gh / 2) + '" text-anchor="middle"';
    s += ' transform="rotate(-90 ' + (ex.left - 22) + ' ' + (ex.top + gh / 2) + ')"';
    s += ' style="fill:var(--canvas-title);font-size:12px;font-weight:600">' + p.axisY + '</text>';
    return s + '</svg>';
  },

  chrome: function (slot, pl, i) {
    if (!slot.label) return '';
    var css = 'display:inline-block;padding:2px 10px;border-radius:999px;'
      + 'background:var(--canvas-chip-bg);color:var(--canvas-chip-tx);font-size:11px;font-weight:600';
    return '<div style="transform:translateY(-26px)"><span style="' + css + '">' + slot.label + '</span></div>';
  }
})`;

export const TEMPLATE_SAMPLES: TemplateSample[] = [
  { key: 'timeline', name: '时间轴', slotModel: 'list', source: TIMELINE },
  { key: 'tree', name: '大纲树', slotModel: 'tree', source: TREE },
  { key: 'grid', name: '四象限', slotModel: 'grid', source: GRID },
];
