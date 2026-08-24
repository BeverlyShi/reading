/**
 * outline/outlineTemplates.ts — 大纲投影用的内置布局模板（提炼到画布 · 批 3）
 *
 * 存法与模板库完全一致：**一段求值出模板对象的代码原文**（见 templateEngine 的契约），
 * 建分区时整段快照进 `canvas_regions.source`——库里改了删了都影响不到已经投出去的分区。
 * 差别只在来路：这三段不进模板库，由 agent 在议题的 `attrs.template` 上点名，投影器现取。
 *
 * 模板只看得见槽位的 `label`（layout 收到的是 FlatSlot），所以「观点的属性」要经由
 * 投影器翻成 label 才到得了模板手里：时间轴吃 `attrs.time`、四象限吃 `attrs.x_value` /
 * `attrs.y_value`（写成 `x,y`），议题级的轴标签则翻成分区参数。这一层的翻译规则由每个
 * 模板自己声明（labelFrom / paramsFrom），投影器不认得任何一个具体模板。
 *
 * 三条硬约束（与模板契约一致）：layout 必须确定性（不许 Math.random / Date.now）、
 * 颜色只用 `--canvas-*` token（皮肤文档的值由宿主注入，且过 SAFE_TOKEN 白名单）、
 * 卡片尺寸一律取 region.cardW/cardH/titleH/dotSize。
 */
import type { ParamValues, SlotModel } from '@/services/canvas/templateEngine';

/** 认领记号：分区代码里有这一句就是「大纲投出来的分区」（议题删了要连它一起收走）。 */
export const OUTLINE_TEMPLATE_TAG = '@outline-template';

export type OutlineTemplateKey = 'grid' | 'timeline' | 'quadrant';

/** HTML 转义（模板代码是自包含的，各自带一份）。 */
const ESC = `function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }`;

const GRID = `({
  // ${OUTLINE_TEMPLATE_TAG} grid
  name: '大纲 · 网格',
  slotModel: 'list',
  params: {
    cols: { type: 'number', label: '每行几张', min: 1, max: 6, step: 1, value: 3 },
    gap:  { type: 'number', label: '卡片间距', min: 24, max: 160, step: 8, value: 48 }
  },
  region: { w: 1400, h: 700 },

  // 骨架：按观点顺序从左到右、从上到下铺格子（兜底模板，不消费任何属性）
  layout: function (slots, p, region) {
    var padX = 56, top = 84;
    var cols = Math.max(1, Math.round(p.cols));
    var stepX = region.cardW + p.gap;
    var stepY = region.cardH + p.gap;
    var placements = [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i];
      var w = s.reveal === 'dot' ? region.dotSize : region.cardW;
      var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
      placements.push({
        slotId: s.id,
        x: padX + (i % cols) * stepX,
        y: top + Math.floor(i / cols) * stepY,
        w: w, h: h
      });
    }
    var rows = Math.max(1, Math.ceil(slots.length / cols));
    return {
      placements: placements,
      size: { w: padX * 2 + cols * stepX - p.gap, h: top + rows * stepY },
      extras: { padX: padX, top: top }
    };
  },

  // 皮肤：一块底板把这堆观点圈成「一个议题」
  skin: function (slots, placements, p, region, ex) {
    var x = ex.padX - 24, y = ex.top - 44;
    var w = Math.max(0, region.w - x * 2), h = Math.max(0, region.h - y - 24);
    return '<div style="position:absolute;left:' + x + 'px;top:' + y + 'px;width:' + w + 'px;height:' + h + 'px;'
      + 'border:1px solid var(--canvas-node-bd);border-radius:20px;background:var(--canvas-node);opacity:0.5"></div>';
  }
})`;

const TIMELINE = `({
  // ${OUTLINE_TEMPLATE_TAG} timeline
  name: '大纲 · 时间轴',
  slotModel: 'list',
  params: {
    laneGap: { type: 'number', label: '泳道间距', min: 40, max: 240, step: 10, value: 80 },
    rowGap:  { type: 'number', label: '同期间距', min: 24, max: 160, step: 8,  value: 40 }
  },
  region: { w: 1400, h: 900 },

  // 骨架：同一个时间的观点排成一条竖泳道，泳道按时间从左到右；没给时间的排在最右一道
  layout: function (slots, p, region) {
    var lanes = [], index = {};
    for (var i = 0; i < slots.length; i++) {
      var key = (slots[i].label || '').trim();
      var at = index['k' + key];
      if (at === undefined) { at = lanes.length; index['k' + key] = at; lanes.push({ key: key, items: [] }); }
      lanes[at].items.push(slots[i]);
    }
    // 两边都是数字按数字比，否则按字符串比；没时间的一律垫底（稳定、不依赖 locale）
    lanes.sort(function (a, b) {
      if (!a.key && !b.key) return 0;
      if (!a.key) return 1;
      if (!b.key) return -1;
      var na = Number(a.key), nb = Number(b.key);
      if (!isNaN(na) && !isNaN(nb)) return na === nb ? 0 : (na < nb ? -1 : 1);
      if (a.key === b.key) return 0;
      return a.key < b.key ? -1 : 1;
    });

    var left = 80, top = 170;
    var placements = [], ticks = [];
    var bottom = top;
    for (var l = 0; l < lanes.length; l++) {
      var x = left + l * (region.cardW + p.laneGap);
      var y = top;
      for (var j = 0; j < lanes[l].items.length; j++) {
        var s = lanes[l].items[j];
        var w = s.reveal === 'dot' ? region.dotSize : region.cardW;
        var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
        placements.push({ slotId: s.id, x: x, y: y, w: w, h: h, lane: l });
        y += h + p.rowGap;
      }
      if (y > bottom) bottom = y;
      ticks.push({ x: x + region.cardW / 2, label: lanes[l].key || '未定时', undated: !lanes[l].key });
    }
    var right = lanes.length > 0 ? left + lanes.length * (region.cardW + p.laneGap) - p.laneGap : left + region.cardW;
    return {
      placements: placements,
      size: { w: right + 60, h: bottom + 40 },
      extras: { ticks: ticks, axisY: top - 62, x0: left - 40, x1: right + 20 }
    };
  },

  // 皮肤：一条横轴 + 每道一个刻度与时间标签
  skin: function (slots, placements, p, region, ex) {
    ${ESC}
    var s = '<svg width="' + region.w + '" height="' + region.h + '" style="position:absolute;left:0;top:0">';
    s += '<line x1="' + ex.x0 + '" y1="' + ex.axisY + '" x2="' + ex.x1 + '" y2="' + ex.axisY + '"';
    s += ' style="stroke:var(--canvas-edge);stroke-width:2;stroke-linecap:round"/>';
    for (var i = 0; i < ex.ticks.length; i++) {
      var t = ex.ticks[i];
      s += '<line x1="' + t.x + '" y1="' + ex.axisY + '" x2="' + t.x + '" y2="' + (ex.axisY + 22) + '"';
      s += ' style="stroke:var(--canvas-edge);stroke-width:1.5"/>';
      s += '<circle cx="' + t.x + '" cy="' + ex.axisY + '" r="6"';
      s += ' style="fill:' + (t.undated ? 'var(--canvas-node)' : 'var(--canvas-accent)') + ';stroke:var(--canvas-edge);stroke-width:1.5"/>';
      s += '<text x="' + t.x + '" y="' + (ex.axisY - 16) + '" text-anchor="middle"';
      s += ' style="fill:var(--canvas-title);font-size:12px;font-weight:600">' + esc(t.label) + '</text>';
    }
    return s + '</svg>';
  }
})`;

const QUADRANT = `({
  // ${OUTLINE_TEMPLATE_TAG} quadrant
  name: '大纲 · 四象限',
  slotModel: 'list',
  params: {
    axisX:  { type: 'text',   label: '横轴',   value: '横轴' },
    axisY:  { type: 'text',   label: '纵轴',   value: '纵轴' },
    planeW: { type: 'number', label: '平面宽', min: 900, max: 2400, step: 40, value: 1400 },
    planeH: { type: 'number', label: '平面高', min: 700, max: 2000, step: 40, value: 1100 }
  },
  region: { w: 1560, h: 1280 },

  // 骨架：槽位标签写着 'x,y' 两维度值，按全体的最小 / 最大归一化摆进平面；
  // 缺值（标签空 / 解析不出两个数）一律摆正中央。同一落点的叠卡按顺序错开一点，免得完全重合。
  layout: function (slots, p, region) {
    var left = 90, top = 80;
    var vals = [];
    var i, s, parts, x, y;
    for (i = 0; i < slots.length; i++) {
      parts = String(slots[i].label || '').split(',');
      x = parts.length === 2 ? Number(parts[0]) : NaN;
      y = parts.length === 2 ? Number(parts[1]) : NaN;
      vals.push({ x: isNaN(x) ? null : x, y: isNaN(y) ? null : y });
    }
    function span(key) {
      var lo = null, hi = null;
      for (var k = 0; k < vals.length; k++) {
        var v = vals[k][key];
        if (v === null) continue;
        if (lo === null || v < lo) lo = v;
        if (hi === null || v > hi) hi = v;
      }
      return { lo: lo, hi: hi };
    }
    var sx = span('x'), sy = span('y');
    function norm(v, sp) {
      if (v === null || sp.lo === null || sp.hi === null || sp.hi === sp.lo) return 0.5;
      return (v - sp.lo) / (sp.hi - sp.lo);
    }

    var innerW = Math.max(0, p.planeW - region.cardW);
    var innerH = Math.max(0, p.planeH - region.cardH);
    var placements = [], used = {};
    for (i = 0; i < slots.length; i++) {
      s = slots[i];
      var w = s.reveal === 'dot' ? region.dotSize : region.cardW;
      var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
      var px = left + Math.round(norm(vals[i].x, sx) * innerW);
      // 纵轴朝上：值越大越靠顶
      var py = top + Math.round((1 - norm(vals[i].y, sy)) * innerH);
      var key = px + ':' + py;
      var n = used[key] || 0; used[key] = n + 1;
      placements.push({ slotId: s.id, x: px + n * 26, y: py + n * 26, w: w, h: h });
    }
    return {
      placements: placements,
      size: { w: left + p.planeW + 60, h: top + p.planeH + 80 },
      extras: { left: left, top: top, w: p.planeW, h: p.planeH }
    };
  },

  // 皮肤：外框 + 十字轴 + 两条轴标题
  skin: function (slots, placements, p, region, ex) {
    ${ESC}
    var cx = ex.left + ex.w / 2, cy = ex.top + ex.h / 2;
    var s = '<svg width="' + region.w + '" height="' + region.h + '" style="position:absolute;left:0;top:0">';
    s += '<rect x="' + ex.left + '" y="' + ex.top + '" width="' + ex.w + '" height="' + ex.h + '" rx="18"';
    s += ' style="fill:var(--canvas-node);fill-opacity:0.5;stroke:var(--canvas-node-bd);stroke-width:1.5"/>';
    s += '<line x1="' + ex.left + '" y1="' + cy + '" x2="' + (ex.left + ex.w) + '" y2="' + cy + '"';
    s += ' style="stroke:var(--canvas-edge);stroke-width:1.6"/>';
    s += '<line x1="' + cx + '" y1="' + ex.top + '" x2="' + cx + '" y2="' + (ex.top + ex.h) + '"';
    s += ' style="stroke:var(--canvas-edge);stroke-width:1.6"/>';
    s += '<text x="' + (ex.left + ex.w) + '" y="' + (cy - 12) + '" text-anchor="end"';
    s += ' style="fill:var(--canvas-title);font-size:12px;font-weight:600">' + esc(p.axisX) + ' →</text>';
    s += '<text x="' + (cx + 12) + '" y="' + (ex.top + 20) + '"';
    s += ' style="fill:var(--canvas-title);font-size:12px;font-weight:600">' + esc(p.axisY) + ' ↑</text>';
    return s + '</svg>';
  }
})`;

/** 一个内置模板：代码原文 + 「大纲属性怎么翻成模板认得的东西」两条规则。 */
export interface OutlineTemplateSpec {
  key: OutlineTemplateKey;
  name: string;
  slotModel: SlotModel;
  source: string;
  /** 观点的 attrs → 槽位标签（模板消费属性的唯一通道）。不消费属性的模板恒返回空串。 */
  labelFrom: (attrs: Record<string, unknown>) => string;
  /** 议题的 attrs → 分区参数覆盖（只认自己声明的键，其余走模板缺省 / 用户调过的值）。 */
  paramsFrom: (attrs: Record<string, unknown>) => ParamValues;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const numeric = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
};

export const OUTLINE_TEMPLATES: Record<OutlineTemplateKey, OutlineTemplateSpec> = {
  grid: {
    key: 'grid',
    name: '大纲 · 网格',
    slotModel: 'list',
    source: GRID,
    labelFrom: () => '',
    paramsFrom: () => ({}),
  },
  timeline: {
    key: 'timeline',
    name: '大纲 · 时间轴',
    slotModel: 'list',
    source: TIMELINE,
    // 时间原样当标签：排序与分道在模板里做（数字按数字比、缺时间垫底）
    labelFrom: attrs => text(attrs.time),
    paramsFrom: () => ({}),
  },
  quadrant: {
    key: 'quadrant',
    name: '大纲 · 四象限',
    slotModel: 'list',
    source: QUADRANT,
    // 两维度值写成 'x,y'；缺一个就整条当没给（模板据此摆到正中央）
    labelFrom: attrs => {
      const x = numeric(attrs.x_value);
      const y = numeric(attrs.y_value);
      return x === null || y === null ? '' : `${x},${y}`;
    },
    paramsFrom: attrs => {
      const params: ParamValues = {};
      const axisX = text(attrs.axis_x);
      const axisY = text(attrs.axis_y);
      if (axisX) params.axisX = axisX;
      if (axisY) params.axisY = axisY;
      return params;
    },
  },
};

/** 议题的 attrs.template → 模板。没写 / 不认得的名字一律回落网格（兜底模板，不挑属性）。 */
export function resolveOutlineTemplate(name: unknown): OutlineTemplateSpec {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return OUTLINE_TEMPLATES[key as OutlineTemplateKey] ?? OUTLINE_TEMPLATES.grid;
}

/**
 * 这块分区是不是大纲投出来的。议题一删，对应的分区也该收走，可那时映射已经随节点一起没了——
 * 只能从代码快照上的认领记号认。用户在「编辑代码」里把记号删了，就等于把这块分区领养走了。
 */
export function isOutlineRegionSource(source: string): boolean {
  return source.includes(OUTLINE_TEMPLATE_TAG);
}
