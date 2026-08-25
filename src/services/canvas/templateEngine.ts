/**
 * canvas/templateEngine.ts — 布局模板引擎（画布布局模板 · 批 1）
 *
 * 全是纯函数：不碰 DOM、不碰库、不碰 store，因为这份代码要能原样搬进 Worker 里跑
 * （用户写的模板代码在 Worker 里求值，主线程不 `new Function` 别人的字符串）。
 * 所以卡片尺寸这类常量也在本文件里定义，不从组件文件 import。
 *
 * 一次渲染的链路：
 *   evaluateTemplate(code) → 拿到函数引用 + 可序列化 manifest
 *   flattenSlots(raw)      → 把原始树/列表拍平成 layout 认得的槽位数组（折叠的子树不下发）
 *   runLayout(...)         → 跑用户的 layout()，校验 placement，算区域尺寸
 *   buildSkinDoc(...)      → 皮肤 / 外衣 / 图例拼成一份完整 HTML 文档，主线程渲进沙箱 iframe
 *
 * 用户代码抛错一律包成带中文说明的 Error 往外扔，由面板 / 区域标题条显示；
 * chrome() / secondary() 是装饰，抛错只当没有，不打断整次渲染。
 */
import type { JsonObject } from '@reading/core/presentation';
import { normalizeJsonObject } from './types';

/** 卡片固定尺寸：模板只决定卡片放哪，不决定卡片多大（产品拍板口径）。 */
export const CARD_METRICS = { cardW: 380, cardH: 460, titleH: 48, dotSize: 24 } as const;

/** 第二呈现区（图例栏）宽度，宿主按 size.w + 这个宽度摆 iframe。 */
export const SECONDARY_W = 240;

/** 区域尺寸兜底：placement 包围盒之外再留一圈边距，以及最小可见尺寸。 */
const REGION_PAD = 60;
const REGION_MIN_W = 240;
const REGION_MIN_H = 200;

export type SlotModel = 'list' | 'tree' | 'grid';
export type Reveal = 'full' | 'title' | 'dot';

const SLOT_MODELS: SlotModel[] = ['list', 'tree', 'grid'];
const REVEALS: Reveal[] = ['full', 'title', 'dot'];

/** 区域里存的原始槽位（`canvas_regions.slots_json` 的元素），tree 用 children 串起来。 */
export interface RawSlot {
  id: string;
  label: string;
  /** 模板的结构化槽位数据（时间值、分组、坐标等）。 */
  data?: JsonObject;
  cardId?: string | null;
  offset?: { dx: number; dy: number };
  reveal?: Reveal;
  collapsed?: boolean;
  children?: RawSlot[];
  cell?: { row: number; col: number };
}

/** 拍平后喂给 layout() 的槽位。字段是契约的一部分，改动等于改模板 API。 */
export interface FlatSlot {
  id: string;
  label: string;
  depth: number;
  parentId: string | null;
  index: number;
  order: number;
  cell: { row: number; col: number } | null;
  collapsed: boolean;
  hasChildren: boolean;
  reveal: Reveal;
  title: string;
  hasCard: boolean;
  data: JsonObject;
}

/** layout() 回的一项。side 之外还允许模板自带字段（皮肤自己认）。 */
export interface Placement {
  slotId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  side?: string;
  [key: string]: unknown;
}

export type ParamValue = number | boolean | string;

export interface ParamDecl {
  type: 'number' | 'boolean' | 'select' | 'text';
  label: string;
  value: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
}

/** 区域参数是 Catalog 验证后的 JSON；参数面板声明的控件仍只编辑标量值。 */
export type ParamValues = JsonObject;

/** 喂给 layout() / skin() 的 region 形参。cardW/cardH/titleH/dotSize 恒为 CARD_METRICS。 */
export interface RegionInput {
  w: number;
  h: number;
  rows: number;
  cols: number;
  cardW: number;
  cardH: number;
  titleH: number;
  dotSize: number;
}

/** 模板的可序列化部分：Worker 往主线程回的就是它（函数过不了 postMessage）。 */
export interface TemplateManifest {
  name: string;
  slotModel: SlotModel;
  params: Record<string, ParamDecl>;
  region: { w: number; h: number };
  initialSlots: RawSlot[];
  hasChrome: boolean;
  hasSecondary: boolean;
  hasReveal: boolean;
}

type LayoutFn = (slots: FlatSlot[], params: ParamValues, region: RegionInput) => unknown;
type SkinFn = (
  slots: FlatSlot[], placements: Placement[], params: ParamValues, region: RegionInput, extras: Record<string, unknown>,
) => unknown;
type ChromeFn = (slot: FlatSlot, placement: Placement, index: number) => unknown;
type SecondaryFn = (slots: FlatSlot[]) => unknown;
type RevealFn = (slot: FlatSlot) => unknown;

/** 求值后的模板：manifest + 函数引用。函数只在求值它的那个线程里有意义。 */
export interface TemplateModule {
  manifest: TemplateManifest;
  layout: LayoutFn;
  skin: SkinFn;
  chrome?: ChromeFn;
  secondary?: SecondaryFn;
  reveal?: RevealFn;
}

export interface LayoutResult {
  placements: Placement[];
  size: { w: number; h: number };
  extras: Record<string, unknown>;
}

export interface RenderInput {
  /** 缺省 = 用模板声明的 initialSlots 现搭一套（模板库面板的预览就是这么跑的） */
  rawSlots?: RawSlot[];
  params?: ParamValues;
  regionInput?: Partial<Pick<RegionInput, 'w' | 'h' | 'rows' | 'cols'>>;
  /** 槽里放的卡片标题：cardId → 标题，供 secondary() 列目录 */
  cardTitles?: Record<string, string>;
  /** 宿主的 --canvas-* 变量值，注进皮肤文档的 :root */
  tokens?: Record<string, string>;
}

export interface RenderResult {
  manifest: TemplateManifest;
  placements: Placement[];
  size: { w: number; h: number };
  skinDoc: string;
  flat: FlatSlot[];
}

// ---------------------------------------------------------------- 求值与校验

/**
 * 模板代码 → 可用的模板对象。代码写坏（语法错 / 缺 layout / slotModel 不认）一律抛
 * 带中文说明的 Error：这是用户按下「解析」「入库」时的确定动作，失败必须说清哪儿坏了。
 */
export function evaluateTemplate(code: string): TemplateModule {
  if (typeof code !== 'string' || !code.trim()) throw new Error('模板代码是空的');
  // Worker 里的 fetch / importScripts 都被删干净了，但 `import("https://…")` 删不掉——
  // 它是语法不是全局，只能在源码进门时按子串拦。误伤（字符串里恰好有这两个词）宁可拒。
  if (code.includes('importScripts') || code.includes('import(')) {
    throw new Error('模板代码不允许动态加载外部模块（import() / importScripts）');
  }

  let value: unknown;
  try {
    // eslint-disable-next-line no-new-func -- 模板代码就是这个功能的输入；在 Worker 沙箱里跑
    value = new Function(`return (${code})`)();
  } catch (err) {
    throw new Error(`模板代码求值失败：${message(err)}`);
  }
  if (!value || typeof value !== 'object') throw new Error('模板代码要求值出一个对象，形如 ({ name, slotModel, layout, skin })');

  const tpl = value as Record<string, unknown>;
  const slotModel = tpl.slotModel;
  if (typeof slotModel !== 'string' || !SLOT_MODELS.includes(slotModel as SlotModel)) {
    throw new Error(`slotModel 必须是 'list' | 'tree' | 'grid' 之一，收到：${String(slotModel)}`);
  }
  if (typeof tpl.layout !== 'function') throw new Error('模板缺少 layout(slots, params, region) 函数');
  if (typeof tpl.skin !== 'function') throw new Error('模板缺少 skin(slots, placements, params, region, extras) 函数');

  const region = tpl.region as { w?: unknown; h?: unknown } | undefined;
  const manifest: TemplateManifest = {
    name: typeof tpl.name === 'string' && tpl.name.trim() ? tpl.name.trim() : '未命名模板',
    slotModel: slotModel as SlotModel,
    params: normalizeParams(tpl.params),
    region: {
      w: num(region?.w, 0),
      h: num(region?.h, 0),
    },
    initialSlots: normalizeSeeds(tpl.initialSlots),
    hasChrome: typeof tpl.chrome === 'function',
    hasSecondary: typeof tpl.secondary === 'function',
    hasReveal: typeof tpl.reveal === 'function',
  };

  return {
    manifest,
    layout: tpl.layout as LayoutFn,
    skin: tpl.skin as SkinFn,
    chrome: manifest.hasChrome ? tpl.chrome as ChromeFn : undefined,
    secondary: manifest.hasSecondary ? tpl.secondary as SecondaryFn : undefined,
    reveal: manifest.hasReveal ? tpl.reveal as RevealFn : undefined,
  };
}

/** 参数声明的当前值（区域没存过 params 时的初值）。 */
export function defaultParams(module: TemplateModule | TemplateManifest): ParamValues {
  const decl = 'manifest' in module ? module.manifest.params : module.params;
  const out: ParamValues = {};
  Object.keys(decl).forEach(k => { out[k] = decl[k].value; });
  return out;
}

/** 脏声明当没声明：一个坏参数不该让整个模板解析不出来（同 mappers 的容错纪律）。 */
function normalizeParams(raw: unknown): Record<string, ParamDecl> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, ParamDecl> = {};
  Object.entries(raw as Record<string, unknown>).forEach(([key, v]) => {
    if (!v || typeof v !== 'object') return;
    const d = v as Record<string, unknown>;
    const type = d.type === 'boolean' || d.type === 'select' || d.type === 'text' ? d.type : 'number';
    const value = d.value;
    if (typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'string') return;
    out[key] = {
      type,
      label: typeof d.label === 'string' ? d.label : key,
      value,
      ...(typeof d.min === 'number' ? { min: d.min } : {}),
      ...(typeof d.max === 'number' ? { max: d.max } : {}),
      ...(typeof d.step === 'number' ? { step: d.step } : {}),
      ...(Array.isArray(d.options) ? { options: d.options.map(String) } : {}),
    };
  });
  return out;
}

/** initialSlots 是「种子」：只留契约里的字段，id 由宿主在建区域时补（见 seedSlots）。 */
function normalizeSeeds(raw: unknown): RawSlot[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): RawSlot[] => {
    if (!item || typeof item !== 'object') return [];
    const s = item as Record<string, unknown>;
    const cell = s.cell as { row?: unknown; col?: unknown } | undefined;
    return [{
      id: '',
      label: typeof s.label === 'string' ? s.label : '',
      ...(s.data && typeof s.data === 'object' && !Array.isArray(s.data)
        ? { data: normalizeJsonObject(s.data) }
        : {}),
      ...(cell ? { cell: { row: num(cell.row, 0), col: num(cell.col, 0) } } : {}),
      ...(Array.isArray(s.children) ? { children: normalizeSeeds(s.children) } : {}),
      ...(isReveal(s.reveal) ? { reveal: s.reveal } : {}),
    }];
  });
}

/** 种子 → 真槽位：补 id。newId 由调用方给，测试里能造出确定的 id。 */
export function seedSlots(seeds: RawSlot[] | undefined, newId: () => string): RawSlot[] {
  return (seeds ?? []).map(seed => ({
    ...seed,
    id: newId(),
    ...(seed.children ? { children: seedSlots(seed.children, newId) } : {}),
  }));
}

// ---------------------------------------------------------------- 拍平

/**
 * 原始树 / 列表 → layout() 认的拍平数组。折叠节点的子树**不出现**在结果里
 * （所以 placement 也不会有它们，宿主据此把对应卡片藏起来）。
 */
export function flattenSlots(
  raw: RawSlot[],
  model: SlotModel,
  module: TemplateModule,
  cardTitles: Record<string, string> = {},
): FlatSlot[] {
  const out: FlatSlot[] = [];

  const effReveal = (slot: RawSlot, flat: FlatSlot): Reveal => {
    if (isReveal(slot.reveal)) return slot.reveal;
    if (module.reveal) {
      try {
        const r = module.reveal(flat);
        if (isReveal(r)) return r;
      } catch {
        // 露出程度只是默认值，模板写坏了就按 full 走，不影响骨架
      }
    }
    return 'full';
  };

  const walk = (list: RawSlot[], depth: number, parentId: string | null) => {
    list.forEach((slot, i) => {
      // tree 之外的模型没有层级，children 一律不下发
      const kids = model === 'tree' ? slot.children ?? [] : [];
      const flat: FlatSlot = {
        id: slot.id,
        label: slot.label ?? '',
        depth,
        parentId,
        index: i,
        order: out.length,
        cell: slot.cell ? { row: slot.cell.row, col: slot.cell.col } : null,
        collapsed: !!slot.collapsed,
        hasChildren: kids.length > 0,
        reveal: 'full',
        title: slot.cardId ? cardTitles[slot.cardId] ?? '' : '',
        hasCard: !!slot.cardId,
        data: normalizeJsonObject(slot.data),
      };
      flat.reveal = effReveal(slot, flat);
      out.push(flat);
      if (kids.length && !slot.collapsed) walk(kids, depth + 1, slot.id);
    });
  };

  walk(raw, 0, null);
  return out;
}

// ---------------------------------------------------------------- 跑 layout

/**
 * 跑模板的 layout()，校验回来的 placement，顺便定区域尺寸：
 * 取「模板声明的 region」「layout 自报的 size」「placement 包围盒 + 边距」三者最大。
 */
export function runLayout(
  module: TemplateModule,
  flat: FlatSlot[],
  params: ParamValues,
  region: RegionInput,
): LayoutResult {
  let res: unknown;
  try {
    res = module.layout(flat, params, region);
  } catch (err) {
    throw new Error(`骨架 layout() 抛错：${message(err)}`);
  }
  if (!res || typeof res !== 'object') throw new Error('layout() 要返回 { placements: [...] }');

  const r = res as { placements?: unknown; size?: { w?: unknown; h?: unknown }; extras?: unknown };
  if (!Array.isArray(r.placements)) throw new Error('layout() 返回的 placements 不是数组');

  const ids = new Set(flat.map(s => s.id));
  const placements: Placement[] = r.placements.map((item, i) => {
    if (!item || typeof item !== 'object') throw new Error(`layout() 的第 ${i + 1} 项不是对象`);
    const p = item as Record<string, unknown>;
    if (typeof p.slotId !== 'string' || !ids.has(p.slotId)) {
      throw new Error(`layout() 的第 ${i + 1} 项 slotId 不是拍平后的槽位：${String(p.slotId)}`);
    }
    (['x', 'y', 'w', 'h'] as const).forEach(k => {
      if (typeof p[k] !== 'number' || !Number.isFinite(p[k] as number)) {
        throw new Error(`layout() 的第 ${i + 1} 项 ${k} 不是有限数字：${String(p[k])}`);
      }
    });
    return p as unknown as Placement;
  });

  let maxX = 0;
  let maxY = 0;
  placements.forEach(p => {
    maxX = Math.max(maxX, p.x + p.w);
    maxY = Math.max(maxY, p.y + p.h);
  });

  return {
    placements,
    size: {
      w: Math.max(REGION_MIN_W, module.manifest.region.w, num(r.size?.w, 0), maxX + REGION_PAD),
      h: Math.max(REGION_MIN_H, module.manifest.region.h, num(r.size?.h, 0), maxY + REGION_PAD),
    },
    extras: (r.extras && typeof r.extras === 'object' ? r.extras : {}) as Record<string, unknown>,
  };
}

// ---------------------------------------------------------------- 皮肤文档

export interface ChromeItem {
  placement: Placement;
  html: string;
}

export interface SkinDocInput {
  skinHtml: string;
  chromes?: ChromeItem[];
  secondaryHtml?: string;
  size: { w: number; h: number };
  tokens?: Record<string, string>;
}

/**
 * 皮肤 + 外衣 + 图例 → 一份完整 HTML 文档，主线程原样塞进 `sandbox=""` 的 iframe
 * （不给脚本，同组件方块的安全口径）。
 *
 * 注入的 HTML 是模板自己产的，不转义——那正是它的产物。**token 的值要过白名单**：
 * 它落在 `<style>` 里，一个 `</style>` 就能从 CSS 变量值里闭合出标签来。
 */
export function buildSkinDoc({ skinHtml, chromes = [], secondaryHtml = '', size, tokens = {} }: SkinDocInput): string {
  const vars = Object.entries(tokens)
    .filter(([name, value]) => /^--[a-zA-Z0-9-]+$/.test(name) && typeof value === 'string' && SAFE_TOKEN.test(value))
    .map(([name, value]) => `${name}:${value.trim()};`)
    .join('');

  const chromeHtml = chromes
    .filter(c => c.html)
    .map(c => `<div class="tpl-chrome" style="left:${c.placement.x}px;top:${c.placement.y}px;width:${c.placement.w}px">${c.html}</div>`)
    .join('');

  const secondary = secondaryHtml
    ? `<div class="tpl-secondary" style="left:${size.w}px;width:${SECONDARY_W}px;height:${size.h}px">${secondaryHtml}</div>`
    : '';

  return `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="${SKIN_CSP}">
<style>
:root{${vars}}
*{box-sizing:border-box}
body{margin:0;width:${size.w + (secondaryHtml ? SECONDARY_W : 0)}px;height:${size.h}px;background:transparent;color:var(--canvas-body);font:13px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
.tpl-skin{position:absolute;left:0;top:0;width:${size.w}px;height:${size.h}px}
.tpl-chrome{position:absolute}
.tpl-secondary{position:absolute;top:0;overflow:hidden;padding:14px 16px;border-left:1px solid var(--canvas-bd);color:var(--canvas-sum);font-size:12px}
.tpl-secondary ol,.tpl-secondary ul{margin:0;padding-left:18px}
.tpl-secondary li{margin-bottom:6px;line-height:1.5}
</style>
</head><body>
<div class="tpl-skin">${skinHtml}</div>${chromeHtml}${secondary}
</body></html>`;
}

/**
 * 皮肤沙箱的内容安全策略：iframe 本就是 `sandbox=""`（无脚本），所以不必写 script-src，
 * 要拦的是模板 HTML 里可能出现的远程 img / 字体 / 背景图——一律不给，只放 data: URI。
 * meta CSP 只在 <head> 里生效，所以皮肤文档是完整 HTML 而不是裸片段。
 */
const SKIN_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** CSS 变量值白名单：颜色 / 数字 / 函数写法够用，够不着 `<` `>` `"` 这些能闭合标签的字符。 */
const SAFE_TOKEN = /^[#a-zA-Z0-9(),.%\s-]+$/;

// ---------------------------------------------------------------- 总入口

/** 求值 → 拍平 → layout → 皮肤文档，一次跑完。Worker 与主线程回退路径共用这一个入口。 */
export function renderTemplate(code: string, input: RenderInput = {}): RenderResult {
  const module = evaluateTemplate(code);
  const { manifest } = module;

  let seq = 0;
  const raw = input.rawSlots ?? seedSlots(manifest.initialSlots, () => `s${++seq}`);
  const params = { ...defaultParams(module), ...(input.params ?? {}) };
  const flat = flattenSlots(raw, manifest.slotModel, module, input.cardTitles ?? {});
  const region = toRegionInput(manifest, raw, input.regionInput);

  const { placements, size, extras } = runLayout(module, flat, params, region);
  region.w = size.w;
  region.h = size.h;

  let skinHtml: string;
  try {
    skinHtml = str(module.skin(flat, placements, params, region, extras));
  } catch (err) {
    throw new Error(`皮肤 skin() 抛错：${message(err)}`);
  }

  const byId = new Map(placements.map(p => [p.slotId, p]));
  const chromes: ChromeItem[] = [];
  if (module.chrome) {
    flat.forEach((slot, i) => {
      const placement = byId.get(slot.id);
      if (!placement) return;
      try {
        const html = str(module.chrome!(slot, placement, i));
        if (html) chromes.push({ placement, html });
      } catch {
        // 外衣是装饰，写坏了当没有——不能连带骨架一起不显示
      }
    });
  }

  let secondaryHtml = '';
  if (module.secondary) {
    try {
      secondaryHtml = str(module.secondary(flat));
    } catch {
      // 同上：图例栏塌了不影响区域本体
    }
  }

  return {
    manifest,
    placements,
    size,
    skinDoc: buildSkinDoc({ skinHtml, chromes, secondaryHtml, size, tokens: input.tokens }),
    flat,
  };
}

/** grid 的 rows/cols 没显式给时按槽位的 cell 推，其余模型恒为 1（同 demo 的 syncGridSize）。 */
function toRegionInput(
  manifest: TemplateManifest,
  raw: RawSlot[],
  given: RenderInput['regionInput'],
): RegionInput {
  let rows = 1;
  let cols = 1;
  if (manifest.slotModel === 'grid') {
    raw.forEach(s => {
      if (!s.cell) return;
      rows = Math.max(rows, s.cell.row + 1);
      cols = Math.max(cols, s.cell.col + 1);
    });
  }
  return {
    w: num(given?.w, manifest.region.w || REGION_MIN_W),
    h: num(given?.h, manifest.region.h || REGION_MIN_H),
    rows: num(given?.rows, rows),
    cols: num(given?.cols, cols),
    ...CARD_METRICS,
  };
}

/**
 * 走一遍原始槽位树，收出「哪个槽里放着哪张卡」（含折叠子树里的）。
 * 宿主装配节点、算 cardTitles、删区域时释放卡片都从这里拿名单。
 */
export function collectSlotCards(raw: RawSlot[]): Array<{ slotId: string; cardId: string }> {
  const out: Array<{ slotId: string; cardId: string }> = [];
  const walk = (list: RawSlot[]) => {
    list.forEach(s => {
      if (s.cardId) out.push({ slotId: s.id, cardId: s.cardId });
      if (s.children) walk(s.children);
    });
  };
  walk(raw);
  return out;
}

// ---------------------------------------------------------------- 槽位操作

/**
 * 对 `RawSlot[]` 的纯操作：一律返回新数组（原数组不动），改完由调用方落库 + 重跑 layout。
 * 编辑模板区域改的是槽位数据，不是代码——这是产品口径，所以这套操作是通用的、与模板无关。
 */
export const slotOps = {
  findSlot(raw: RawSlot[], slotId: string): RawSlot | null {
    const hit = locate(raw, slotId);
    return hit ? hit.list[hit.index] : null;
  },

  insertBefore(raw: RawSlot[], slotId: string, newId: () => string, label = '新槽位'): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      hit.list.splice(hit.index, 0, blank(newId(), label, hit.list[hit.index].cell));
    });
  },

  insertAfter(raw: RawSlot[], slotId: string, newId: () => string, label = '新槽位'): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      hit.list.splice(hit.index + 1, 0, blank(newId(), label, hit.list[hit.index].cell));
    });
  },

  moveUp(raw: RawSlot[], slotId: string): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      if (hit.index <= 0) return;
      hit.list.splice(hit.index - 1, 0, hit.list.splice(hit.index, 1)[0]);
    });
  },

  moveDown(raw: RawSlot[], slotId: string): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      if (hit.index >= hit.list.length - 1) return;
      hit.list.splice(hit.index + 1, 0, hit.list.splice(hit.index, 1)[0]);
    });
  },

  /** tree 模型连子树一起删——子节点没了父节点就没地方挂了。 */
  remove(raw: RawSlot[], slotId: string): RawSlot[] {
    return withLocate(raw, slotId, hit => { hit.list.splice(hit.index, 1); });
  },

  addChild(raw: RawSlot[], slotId: string, newId: () => string, label = '新节点'): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      const node = hit.list[hit.index];
      node.children = [...(node.children ?? []), blank(newId(), label)];
      node.collapsed = false;
    });
  },

  addSibling(raw: RawSlot[], slotId: string, newId: () => string, label = '新节点'): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      hit.list.splice(hit.index + 1, 0, blank(newId(), label));
    });
  },

  toggleCollapse(raw: RawSlot[], slotId: string): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      const node = hit.list[hit.index];
      node.collapsed = !node.collapsed;
    });
  },

  setLabel(raw: RawSlot[], slotId: string, label: string): RawSlot[] {
    return withLocate(raw, slotId, hit => { hit.list[hit.index].label = label; });
  },

  setData(raw: RawSlot[], slotId: string, data: JsonObject): RawSlot[] {
    return withLocate(raw, slotId, hit => { hit.list[hit.index].data = normalizeJsonObject(data); });
  },

  /** null = 撤掉手动覆盖，回落模板的 reveal()。 */
  setReveal(raw: RawSlot[], slotId: string, reveal: Reveal | null): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      const node = hit.list[hit.index];
      if (reveal) node.reveal = reveal;
      else delete node.reveal;
    });
  },

  setOffset(raw: RawSlot[], slotId: string, offset: { dx: number; dy: number }): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      hit.list[hit.index].offset = { dx: offset.dx, dy: offset.dy };
    });
  },

  setCard(raw: RawSlot[], slotId: string, cardId: string | null): RawSlot[] {
    return withLocate(raw, slotId, hit => {
      const node = hit.list[hit.index];
      if (cardId) node.cardId = cardId;
      else delete node.cardId;
      node.offset = { dx: 0, dy: 0 };
    });
  },

  /** grid：新的一行铺满当前列数的空槽。返回新槽位与新格数（宿主要一起落库）。 */
  addRow(raw: RawSlot[], rows: number, cols: number, newId: () => string): { slots: RawSlot[]; rows: number; cols: number } {
    const slots = cloneSlots(raw);
    for (let c = 0; c < cols; c++) slots.push(blank(newId(), '', { row: rows, col: c }));
    return { slots, rows: rows + 1, cols };
  },

  addCol(raw: RawSlot[], rows: number, cols: number, newId: () => string): { slots: RawSlot[]; rows: number; cols: number } {
    const slots = cloneSlots(raw);
    for (let r = 0; r < rows; r++) slots.push(blank(newId(), '', { row: r, col: cols }));
    return { slots, rows, cols: cols + 1 };
  },
};

function blank(id: string, label: string, cell?: { row: number; col: number }): RawSlot {
  return {
    id,
    label,
    offset: { dx: 0, dy: 0 },
    ...(cell ? { cell: { row: cell.row, col: cell.col } } : {}),
  };
}

interface Located {
  list: RawSlot[];
  index: number;
}

function locate(list: RawSlot[], slotId: string): Located | null {
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === slotId) return { list, index: i };
    const kids = list[i].children;
    if (kids) {
      const hit = locate(kids, slotId);
      if (hit) return hit;
    }
  }
  return null;
}

/** 先整棵克隆再在克隆体上原地改：调用方拿到的永远是新数组，原数组一个字段都没动。 */
function withLocate(raw: RawSlot[], slotId: string, fn: (hit: Located) => void): RawSlot[] {
  const next = cloneSlots(raw);
  const hit = locate(next, slotId);
  if (!hit) return raw;
  fn(hit);
  return next;
}

function cloneSlots(list: RawSlot[]): RawSlot[] {
  return list.map(s => ({
    ...s,
    ...(s.offset ? { offset: { ...s.offset } } : {}),
    ...(s.cell ? { cell: { ...s.cell } } : {}),
    ...(s.data ? { data: normalizeJsonObject(s.data) } : {}),
    ...(s.children ? { children: cloneSlots(s.children) } : {}),
  }));
}

// ---------------------------------------------------------------- 杂项

function isReveal(v: unknown): v is Reveal {
  return typeof v === 'string' && REVEALS.includes(v as Reveal);
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
