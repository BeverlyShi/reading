/**
 * 大纲可视化的内置运行时模板。Catalog 里的 AI 说明由 `@reading/core/presentation`
 * 统一管理；这里只保留可被 templateEngine 求值、布局和渲染的 source。
 *
 * 旧的 grid / timeline / quadrant 名称继续解析，分别映射到 general / chronology /
 * matrix 的同一份运行时资产。
 */
import {
  builtinTemplateRefFromSource,
  type JsonObject,
  type TemplateIntent,
} from '@reading/core/presentation';
import type { ParamValues, SlotModel } from '@/services/canvas/templateEngine';

export const OUTLINE_TEMPLATE_TAG = '@outline-template';

export type CanonicalOutlineTemplateKey = TemplateIntent;
export type LegacyOutlineTemplateKey = 'grid' | 'timeline' | 'quadrant';
export type OutlineTemplateKey = CanonicalOutlineTemplateKey | LegacyOutlineTemplateKey;

const GENERAL = `({
  // ${OUTLINE_TEMPLATE_TAG} general
  name: '通用网格', slotModel: 'list',
  params: {
    direction: { type: 'select', label: '方向', options: ['horizontal', 'vertical'], value: 'horizontal' },
    density: { type: 'select', label: '密度', options: ['compact', 'comfortable'], value: 'comfortable' }
  },
  region: { w: 1400, h: 700 },
  initialSlots: [{ label: '观点一' }, { label: '观点二' }, { label: '观点三' }],
  layout: function (slots, p, region) {
    var left = 56, top = 84, gap = p.density === 'compact' ? 28 : 56;
    var cols = p.direction === 'vertical' ? 1 : 3, dx = region.cardW + gap, dy = region.cardH + gap, placements = [];
    for (var i = 0; i < slots.length; i++) {
      var s = slots[i], w = s.reveal === 'dot' ? region.dotSize : region.cardW;
      var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
      placements.push({ slotId: s.id, x: left + (i % cols) * dx, y: top + Math.floor(i / cols) * dy, w: w, h: h });
    }
    return { placements: placements, size: { w: left * 2 + Math.min(cols, Math.max(1, slots.length)) * dx, h: top + Math.max(1, Math.ceil(slots.length / cols)) * dy }, extras: { left: left, top: top } };
  },
  skin: function (slots, placements, p, region, ex) {
    return '<div style="position:absolute;left:' + (ex.left - 24) + 'px;top:' + (ex.top - 44) + 'px;width:' + Math.max(0, region.w - ex.left) + 'px;height:' + Math.max(0, region.h - ex.top + 20) + 'px;border:1px solid var(--canvas-node-bd);border-radius:20px;background:var(--canvas-node);opacity:.5"></div>';
  }
})`;

const CHRONOLOGY = `({
  // ${OUTLINE_TEMPLATE_TAG} chronology
  name: '时间轴', slotModel: 'list',
  params: {
    direction: { type: 'select', label: '方向', options: ['horizontal', 'vertical'], value: 'horizontal' },
    axis_label: { type: 'text', label: '时间轴名称', value: '' }
  },
  region: { w: 1500, h: 760 },
  initialSlots: [{ label: '2024', data: { time_value: '2024', time_label: '2024' } }, { label: '2025', data: { time_value: '2025', time_label: '2025' } }],
  layout: function (slots, p, region) {
    function time(s) { var v = s.data && s.data.time_value; return v == null || v === '' ? String(s.label || '') : String(v); }
    function label(s) { var v = s.data && s.data.time_label; return v == null || v === '' ? time(s) : String(v); }
    var ordered = slots.slice().sort(function (a, b) { var av = time(a), bv = time(b); if (!av) return 1; if (!bv) return -1; return av < bv ? -1 : (av > bv ? 1 : a.order - b.order); });
    var left = 80, top = 150, placements = [], ticks = [];
    for (var i = 0; i < ordered.length; i++) {
      var s = ordered[i], w = s.reveal === 'dot' ? region.dotSize : region.cardW;
      var h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH);
      var x = p.direction === 'vertical' ? left + 80 : left + i * (region.cardW + 80);
      var y = p.direction === 'vertical' ? top + i * (region.cardH + 80) : top;
      placements.push({ slotId: s.id, x: x, y: y, w: w, h: h });
      ticks.push({ x: x + w / 2, y: y - 52, label: label(s) || '未定时' });
    }
    return { placements: placements, extras: { ticks: ticks, vertical: p.direction === 'vertical', left: left, top: top } };
  },
  skin: function (slots, placements, p, region, ex) {
    function esc(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
    var s = '<svg width="' + region.w + '" height="' + region.h + '">';
    if (ex.vertical) s += '<line x1="' + (ex.left + 40) + '" y1="60" x2="' + (ex.left + 40) + '" y2="' + (region.h - 30) + '" style="stroke:var(--canvas-edge);stroke-width:2"/>';
    else s += '<line x1="40" y1="' + (ex.top - 38) + '" x2="' + (region.w - 40) + '" y2="' + (ex.top - 38) + '" style="stroke:var(--canvas-edge);stroke-width:2"/>';
    for (var i = 0; i < ex.ticks.length; i++) { var t = ex.ticks[i]; s += '<circle cx="' + t.x + '" cy="' + (t.y + 14) + '" r="6" style="fill:var(--canvas-accent)"/><text x="' + t.x + '" y="' + t.y + '" text-anchor="middle" style="fill:var(--canvas-title);font-family:var(--canvas-font-title,inherit);font-size:var(--canvas-fs-sum,12px);font-weight:var(--canvas-fw-title,600)">' + esc(t.label) + '</text>'; }
    return s + '</svg>';
  }
})`;

const COMPARISON = `({
  // ${OUTLINE_TEMPLATE_TAG} comparison
  name: '并列对比', slotModel: 'list',
  params: {
    axis_label: { type: 'text', label: '对比维度', value: '' }
  },
  region: { w: 1500, h: 1000 },
  initialSlots: [{ label: 'A', data: { comparison_group: 'A', order: 0 } }, { label: 'B', data: { comparison_group: 'B', order: 0 } }],
  layout: function (slots, p, region) {
    var groups = [], indexes = {}, placements = [], heads = [];
    for (var i = 0; i < slots.length; i++) { var g = String(slots[i].data && slots[i].data.comparison_group || '其他'); if (indexes[g] === undefined) { indexes[g] = groups.length; groups.push({ name: g, items: [] }); } groups[indexes[g]].items.push(slots[i]); }
    for (var q = 0; q < groups.length; q++) groups[q].items.sort(function (a, b) { return Number(a.data && a.data.order || 0) - Number(b.data && b.data.order || 0) || a.order - b.order; });
    var left = 60, top = 120, bottom = top;
    for (var c = 0; c < groups.length; c++) { var x = left + c * (region.cardW + 80), y = top; heads.push({ x: x + region.cardW / 2, name: groups[c].name }); for (var j = 0; j < groups[c].items.length; j++) { var item = groups[c].items[j], w = item.reveal === 'dot' ? region.dotSize : region.cardW, h = item.reveal === 'dot' ? region.dotSize : (item.reveal === 'title' ? region.titleH : region.cardH); placements.push({ slotId: item.id, x: x, y: y, w: w, h: h }); y += h + 40; } bottom = Math.max(bottom, y); }
    return { placements: placements, size: { w: left * 2 + Math.max(1, groups.length) * (region.cardW + 80), h: bottom + 40 }, extras: { heads: heads } };
  },
  skin: function (slots, placements, p, region, ex) { function esc(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); } var s = '<svg width="' + region.w + '" height="' + region.h + '">'; for (var i = 0; i < ex.heads.length; i++) { var h = ex.heads[i]; s += '<text x="' + h.x + '" y="54" text-anchor="middle" style="fill:var(--canvas-title);font-family:var(--canvas-font-title,inherit);font-size:var(--canvas-fs-title,15px);font-weight:var(--canvas-fw-title,700)">' + esc(h.name) + '</text><line x1="' + (h.x - region.cardW / 2) + '" y1="72" x2="' + (h.x + region.cardW / 2) + '" y2="72" style="stroke:var(--canvas-edge)"/>'; } return s + '</svg>'; }
})`;

const HIERARCHY = `({
  // ${OUTLINE_TEMPLATE_TAG} hierarchy
  name: '层级树', slotModel: 'tree',
  params: {
    direction: { type: 'select', label: '方向', options: ['top_down', 'left_right'], value: 'left_right' }
  },
  region: { w: 1500, h: 1000 },
  initialSlots: [{ label: '根节点', children: [{ label: '子节点一' }, { label: '子节点二' }] }],
  layout: function (slots, p, region) {
    function nw(s) { return s.reveal === 'dot' ? region.dotSize : region.cardW; } function nh(s) { return s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH); }
    var kids = {}, pos = {}, cursor = 40; for (var i = 0; i < slots.length; i++) { var k = slots[i].parentId || 'root'; (kids[k] = kids[k] || []).push(slots[i]); }
    function place(s) { var cs = kids[s.id] || [], y; if (!cs.length) { y = cursor; cursor += nh(s) + 44; } else { var ys = []; for (var j = 0; j < cs.length; j++) ys.push(place(cs[j])); y = (ys[0] + nh(cs[0]) / 2 + ys[ys.length - 1] + nh(cs[cs.length - 1]) / 2) / 2 - nh(s) / 2; cursor = Math.max(cursor, y + nh(s) + 44); } pos[s.id] = Math.max(40, y); return pos[s.id]; }
    var roots = kids.root || []; for (var r = 0; r < roots.length; r++) place(roots[r]);
    var placements = [], byId = {}; for (var m = 0; m < slots.length; m++) { var it = slots[m], horizontal = p.direction !== 'top_down', pl = { slotId: it.id, x: horizontal ? 40 + it.depth * 460 : Math.round(pos[it.id] || 40), y: horizontal ? Math.round(pos[it.id] || 40) : 40 + it.depth * 540, w: nw(it), h: nh(it) }; placements.push(pl); byId[it.id] = pl; }
    var edges = []; for (var n = 0; n < slots.length; n++) { var child = slots[n]; if (!child.parentId) continue; var a = byId[child.parentId], b = byId[child.id]; if (a && b) edges.push({ x1: a.x + a.w, y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 }); }
    return { placements: placements, extras: { edges: edges } };
  },
  skin: function (slots, placements, p, region, ex) { var s = '<svg width="' + region.w + '" height="' + region.h + '">'; for (var i = 0; i < ex.edges.length; i++) { var e = ex.edges[i], c = (e.x2 - e.x1) * .5; s += '<path d="M' + e.x1 + ' ' + e.y1 + ' C' + (e.x1 + c) + ' ' + e.y1 + ',' + (e.x2 - c) + ' ' + e.y2 + ',' + e.x2 + ' ' + e.y2 + '" style="fill:none;stroke:var(--canvas-edge);stroke-width:1.8"/>'; } return s + '</svg>'; },
  reveal: function (slot) { return slot.depth >= 2 ? 'title' : 'full'; }
})`;

const MATRIX = `({
  // ${OUTLINE_TEMPLATE_TAG} matrix
  name: '二维矩阵', slotModel: 'list',
  params: {
    x_axis_label: { type: 'text', label: '横轴', value: '横轴' },
    y_axis_label: { type: 'text', label: '纵轴', value: '纵轴' }
  },
  region: { w: 1540, h: 1260 },
  initialSlots: [{ data: { x: 0, y: 0 } }, { data: { x: 1, y: 1 } }],
  layout: function (slots, p, region) {
    var left = 80, top = 70, planeW = 1400, planeH = 1080, placements = [], used = {};
    for (var i = 0; i < slots.length; i++) { var s = slots[i], x = Number(s.data && s.data.x), y = Number(s.data && s.data.y); x = isFinite(x) ? Math.max(0, Math.min(1, x)) : .5; y = isFinite(y) ? Math.max(0, Math.min(1, y)) : .5; var w = s.reveal === 'dot' ? region.dotSize : region.cardW, h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH), px = left + Math.round(x * (planeW - region.cardW)), py = top + Math.round((1 - y) * (planeH - region.cardH)), key = px + ':' + py, at = used[key] || 0; used[key] = at + 1; placements.push({ slotId: s.id, x: px + at * 24, y: py + at * 24, w: w, h: h }); }
    return { placements: placements, extras: { left: left, top: top, w: planeW, h: planeH } };
  },
  skin: function (slots, placements, p, region, ex) { function esc(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); } var cx = ex.left + ex.w / 2, cy = ex.top + ex.h / 2; return '<svg width="' + region.w + '" height="' + region.h + '"><rect x="' + ex.left + '" y="' + ex.top + '" width="' + ex.w + '" height="' + ex.h + '" rx="18" style="fill:var(--canvas-node);fill-opacity:.5;stroke:var(--canvas-node-bd)"/><line x1="' + ex.left + '" y1="' + cy + '" x2="' + (ex.left + ex.w) + '" y2="' + cy + '" style="stroke:var(--canvas-edge)"/><line x1="' + cx + '" y1="' + ex.top + '" x2="' + cx + '" y2="' + (ex.top + ex.h) + '" style="stroke:var(--canvas-edge)"/><text x="' + (ex.left + ex.w) + '" y="' + (cy - 12) + '" text-anchor="end" style="fill:var(--canvas-title);font-size:var(--canvas-fs-sum,12px)">' + esc(p.x_axis_label) + ' →</text><text x="' + (cx + 12) + '" y="' + (ex.top + 20) + '" style="fill:var(--canvas-title);font-size:var(--canvas-fs-sum,12px)">' + esc(p.y_axis_label) + ' ↑</text></svg>'; }
})`;

const PROCESS = `({
  // ${OUTLINE_TEMPLATE_TAG} process
  name: '流程', slotModel: 'list',
  params: {
    direction: { type: 'select', label: '方向', options: ['horizontal', 'vertical'], value: 'horizontal' }
  },
  region: { w: 1600, h: 760 },
  initialSlots: [{ label: '步骤一', data: { step: 1 } }, { label: '步骤二', data: { step: 2 } }, { label: '步骤三', data: { step: 3 } }],
  layout: function (slots, p, region) { var ordered = slots.slice().sort(function (a, b) { var av = Number(a.data && a.data.step), bv = Number(b.data && b.data.step); if (!isFinite(av)) av = a.order; if (!isFinite(bv)) bv = b.order; return av - bv || a.order - b.order; }), placements = [], arrows = [], left = 70, top = 100, gap = 90; for (var i = 0; i < ordered.length; i++) { var s = ordered[i], w = s.reveal === 'dot' ? region.dotSize : region.cardW, h = s.reveal === 'dot' ? region.dotSize : (s.reveal === 'title' ? region.titleH : region.cardH), x = p.direction === 'vertical' ? left : left + i * (region.cardW + gap), y = p.direction === 'vertical' ? top + i * (region.cardH + gap) : top; placements.push({ slotId: s.id, x: x, y: y, w: w, h: h }); if (i) { var prev = placements[i - 1]; arrows.push(p.direction === 'vertical' ? { x1: prev.x + prev.w / 2, y1: prev.y + prev.h, x2: x + w / 2, y2: y } : { x1: prev.x + prev.w, y1: prev.y + prev.h / 2, x2: x, y2: y + h / 2 }); } } return { placements: placements, extras: { arrows: arrows } }; },
  skin: function (slots, placements, p, region, ex) { var s = '<svg width="' + region.w + '" height="' + region.h + '"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" style="fill:var(--canvas-edge)"/></marker></defs>'; for (var i = 0; i < ex.arrows.length; i++) { var a = ex.arrows[i]; s += '<line x1="' + a.x1 + '" y1="' + a.y1 + '" x2="' + a.x2 + '" y2="' + a.y2 + '" style="stroke:var(--canvas-edge);stroke-width:2" marker-end="url(#arrow)"/>'; } return s + '</svg>'; }
})`;

const SPATIAL = `({
  // ${OUTLINE_TEMPLATE_TAG} spatial
  name: '空间布局', slotModel: 'list',
  params: {
    coordinate_label: { type: 'text', label: '空间名称', value: '' }
  },
  region: { w: 1560, h: 1280 },
  initialSlots: [{ data: { x: 0, y: 0 } }, { data: { x: 1, y: 1 } }],
  layout: function (slots, p, region) { var left = 90, top = 80, planeW = 1400, planeH = 1100, placements = [], used = {}; for (var n = 0; n < slots.length; n++) { var item = slots[n], x = Number(item.data && item.data.x), y = Number(item.data && item.data.y); if (!isFinite(x) || !isFinite(y)) { var parts = String(item.label || '').split(','); x = Number(parts[0]); y = Number(parts[1]); } x = isFinite(x) ? Math.max(0, Math.min(1, x)) : .5; y = isFinite(y) ? Math.max(0, Math.min(1, y)) : .5; var w = item.reveal === 'dot' ? region.dotSize : region.cardW, h = item.reveal === 'dot' ? region.dotSize : (item.reveal === 'title' ? region.titleH : region.cardH), px = left + Math.round(x * Math.max(0, planeW - region.cardW)), py = top + Math.round(y * Math.max(0, planeH - region.cardH)), key = px + ':' + py, at = used[key] || 0; used[key] = at + 1; placements.push({ slotId: item.id, x: px + at * 24, y: py + at * 24, w: w, h: h }); } return { placements: placements, size: { w: left + planeW + 60, h: top + planeH + 80 }, extras: { left: left, top: top, w: planeW, h: planeH } }; },
  skin: function (slots, placements, p, region, ex) { function esc(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;'); } var s = '<svg width="' + region.w + '" height="' + region.h + '"><rect x="' + ex.left + '" y="' + ex.top + '" width="' + ex.w + '" height="' + ex.h + '" rx="18" style="fill:var(--canvas-node);fill-opacity:.35;stroke:var(--canvas-node-bd);stroke-dasharray:8 6"/>'; if (p.coordinate_label) s += '<text x="' + (ex.left + 16) + '" y="' + (ex.top + 28) + '" style="fill:var(--canvas-title);font-family:var(--canvas-font-title,inherit);font-size:var(--canvas-fs-body,13px);font-weight:var(--canvas-fw-title,600)">' + esc(p.coordinate_label) + '</text>'; return s + '</svg>'; }
})`;

export interface OutlineTemplateSpec {
  key: OutlineTemplateKey;
  canonicalKey: CanonicalOutlineTemplateKey;
  name: string;
  slotModel: SlotModel;
  source: string;
  labelFrom: (attrs: Record<string, unknown>) => string;
  dataFrom: (attrs: Record<string, unknown>) => JsonObject;
  paramsFrom: (attrs: Record<string, unknown>) => ParamValues;
}

const text = (value: unknown): string => (
  typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
);
const number = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
};
const emptyData = (): JsonObject => ({});
const emptyParams = (): ParamValues => ({});

const canonical: Record<CanonicalOutlineTemplateKey, OutlineTemplateSpec> = {
  general: { key: 'general', canonicalKey: 'general', name: '通用网格', slotModel: 'list', source: GENERAL, labelFrom: () => '', dataFrom: emptyData, paramsFrom: emptyParams },
  chronology: { key: 'chronology', canonicalKey: 'chronology', name: '时间轴', slotModel: 'list', source: CHRONOLOGY, labelFrom: attrs => text(attrs.time_value ?? attrs.time), dataFrom: attrs => { const value = text(attrs.time_value ?? attrs.time); const label = text(attrs.time_label); return { ...(value ? { time_value: value } : {}), ...(label ? { time_label: label } : {}) }; }, paramsFrom: emptyParams },
  comparison: { key: 'comparison', canonicalKey: 'comparison', name: '并列对比', slotModel: 'list', source: COMPARISON, labelFrom: attrs => text(attrs.comparison_group ?? attrs.group), dataFrom: attrs => { const group = text(attrs.comparison_group ?? attrs.group); const order = number(attrs.order); return { ...(group ? { comparison_group: group } : {}), ...(order === null ? {} : { order }) }; }, paramsFrom: emptyParams },
  hierarchy: { key: 'hierarchy', canonicalKey: 'hierarchy', name: '层级树', slotModel: 'tree', source: HIERARCHY, labelFrom: () => '', dataFrom: attrs => { const depth = number(attrs.depth); const parent = text(attrs.parent_claim_id); const order = number(attrs.order); return { ...(depth === null ? {} : { depth }), parent_claim_id: parent || null, ...(order === null ? {} : { order }) }; }, paramsFrom: emptyParams },
  matrix: { key: 'matrix', canonicalKey: 'matrix', name: '二维矩阵', slotModel: 'list', source: MATRIX, labelFrom: attrs => { const x = number(attrs.x_value ?? attrs.x), y = number(attrs.y_value ?? attrs.y); return x === null || y === null ? '' : `${x},${y}`; }, dataFrom: attrs => { const x = number(attrs.x_value ?? attrs.x); const y = number(attrs.y_value ?? attrs.y); return { ...(x === null ? {} : { x }), ...(y === null ? {} : { y }) }; }, paramsFrom: attrs => ({ ...(text(attrs.axis_x) ? { x_axis_label: text(attrs.axis_x) } : {}), ...(text(attrs.axis_y) ? { y_axis_label: text(attrs.axis_y) } : {}) }) },
  process: { key: 'process', canonicalKey: 'process', name: '流程', slotModel: 'list', source: PROCESS, labelFrom: () => '', dataFrom: attrs => { const step = number(attrs.step ?? attrs.order); const label = text(attrs.phase_label); return { ...(step === null ? {} : { step }), ...(label ? { phase_label: label } : {}) }; }, paramsFrom: emptyParams },
  spatial: { key: 'spatial', canonicalKey: 'spatial', name: '空间布局', slotModel: 'list', source: SPATIAL, labelFrom: attrs => { const x = number(attrs.x_value ?? attrs.x), y = number(attrs.y_value ?? attrs.y); return x === null || y === null ? '' : `${x},${y}`; }, dataFrom: attrs => { const x = number(attrs.x_value ?? attrs.x), y = number(attrs.y_value ?? attrs.y); return { ...(x === null ? {} : { x }), ...(y === null ? {} : { y }), ...(text(attrs.location_label) ? { location_label: text(attrs.location_label) } : {}) }; }, paramsFrom: attrs => ({ ...(text(attrs.coordinate_label) ? { coordinate_label: text(attrs.coordinate_label) } : {}) }) },
};

const legacy = (key: LegacyOutlineTemplateKey, spec: OutlineTemplateSpec): OutlineTemplateSpec => ({ ...spec, key });

export const OUTLINE_TEMPLATES: Record<OutlineTemplateKey, OutlineTemplateSpec> = {
  ...canonical,
  grid: legacy('grid', canonical.general),
  timeline: legacy('timeline', canonical.chronology),
  quadrant: {
    ...legacy('quadrant', canonical.matrix),
    paramsFrom: attrs => ({
      ...(text(attrs.axis_x) ? { axisX: text(attrs.axis_x) } : {}),
      ...(text(attrs.axis_y) ? { axisY: text(attrs.axis_y) } : {}),
    }),
  },
};

/** Catalog/UI 只遍历这七项，避免把兼容别名当成额外模板。 */
export const BUILTIN_OUTLINE_TEMPLATES: OutlineTemplateSpec[] = [
  canonical.general,
  canonical.chronology,
  canonical.comparison,
  canonical.hierarchy,
  canonical.matrix,
  canonical.process,
  canonical.spatial,
];

export function resolveOutlineTemplate(name: unknown): OutlineTemplateSpec {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  return OUTLINE_TEMPLATES[key as OutlineTemplateKey] ?? OUTLINE_TEMPLATES.grid;
}

export function isOutlineRegionSource(source: string): boolean {
  return builtinTemplateRefFromSource(source) !== null;
}
