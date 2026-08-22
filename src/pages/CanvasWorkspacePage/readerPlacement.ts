/**
 * readerPlacement.ts — 阅读栏摆放几何（纯函数，零 DOM 依赖）
 *
 * 阅读栏有两种常态形态，外加一个盖住一切的放大态：
 * - docked：贴在内容库侧栏右边的一条，真实挤窄画布（宽度另有一份持久化，见 ws_reader_width_*）
 * - float：浮在画布上的一扇窗，位置与宽高都由用户拖定
 * 坐标系一律是「画布主体容器」的局部坐标（CanvasWorkspacePage 的 bodyRef），不是视口——
 * 浮窗因此天然出不了画布区，压不到左边的内容库侧栏上去。
 *
 * 与全局 Agent 那套锚点几何（anchorGeometry.ts）刻意不共用：Agent 的浮窗是从悬浮球那个角
 * 长出来的，几何起点是球心；阅读栏没有球，拖的就是窗本身的左上角。两边共享的是常量口径与
 * 「拖到边缘带即预告停靠」这条交互直觉，不是同一套公式。
 *
 * 左右分家（评审决策）：阅读栏停靠恒在左，Agent 停靠只允许右。所以这里只认左边缘吸附带。
 */

/** 浮窗最小尺寸：再小就装不下一栏正文了 */
export const FLOAT_MIN_W = 320;
export const FLOAT_MIN_H = 240;
/** 浮窗离容器边缘的最小留白 */
export const FLOAT_MARGIN = 12;
/** 左边缘吸附带：拖动中指针进入即预告「松手贴回左栏」 */
export const SNAP_BAND = 56;
/** 容器窄于此值不给浮窗：浮窗还没画布宽，摆哪都是挡着自己 */
export const FLOAT_MIN_CONTAINER_W = 640;
/** 浮窗默认尺寸（只在没有任何持久化记录、又不是从 docked 拖出来时用） */
export const FLOAT_DEFAULT_W = 520;
export const FLOAT_DEFAULT_H = 640;

export interface ReaderFloat {
  /** 相对画布主体容器的左上角坐标 */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 阅读栏摆放：形态 + 浮窗几何。
 * 浮窗几何在 docked 态也一直留着——贴回左栏再拖出来，还是原来那扇窗那么大、在原来那儿。
 */
export interface ReaderPlacement {
  mode: 'docked' | 'float';
  float: ReaderFloat;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(v, max));
}

/** 容器够不够宽到值得开浮窗（窄容器一律按 docked 渲染，也不给拖出去） */
export function canFloat(containerW: number): boolean {
  return containerW >= FLOAT_MIN_CONTAINER_W;
}

/** 浮窗默认几何：容器左侧起手、垂直居中，尺寸取默认值与容器能给的更小者 */
export function defaultFloat(containerW: number, containerH: number): ReaderFloat {
  const w = Math.min(FLOAT_DEFAULT_W, Math.max(FLOAT_MIN_W, containerW - FLOAT_MARGIN * 2));
  const h = Math.min(FLOAT_DEFAULT_H, Math.max(FLOAT_MIN_H, containerH - FLOAT_MARGIN * 2));
  return clampFloat({ x: FLOAT_MARGIN * 2, y: Math.round((containerH - h) / 2), w, h }, containerW, containerH);
}

/**
 * 把一份浮窗几何夹回当前容器：先夹尺寸再夹位置（顺序不能反——先按旧尺寸夹位置，
 * 尺寸再被收窄就会在右/下边留出一条空隙）。容器比最小尺寸还小时以最小尺寸为准，
 * 宁可溢出一点也不返回负数尺寸。
 */
export function clampFloat(f: ReaderFloat, containerW: number, containerH: number): ReaderFloat {
  const w = clamp(f.w, FLOAT_MIN_W, Math.max(FLOAT_MIN_W, containerW - FLOAT_MARGIN * 2));
  const h = clamp(f.h, FLOAT_MIN_H, Math.max(FLOAT_MIN_H, containerH - FLOAT_MARGIN * 2));
  return {
    w,
    h,
    x: clamp(f.x, FLOAT_MARGIN, Math.max(FLOAT_MARGIN, containerW - w - FLOAT_MARGIN)),
    y: clamp(f.y, FLOAT_MARGIN, Math.max(FLOAT_MARGIN, containerH - h - FLOAT_MARGIN)),
  };
}

/** 拖动中的吸附判定：指针（容器局部 x）进左边缘带即预告贴回左栏 */
export function snapsToDock(pointerX: number): boolean {
  return pointerX <= SNAP_BAND;
}

/** 默认摆放：贴边一条（图 2 那个位置就是常态） */
export function defaultPlacement(containerW: number, containerH: number): ReaderPlacement {
  return { mode: 'docked', float: defaultFloat(containerW, containerH) };
}

/**
 * 落库读回来的摆放兜底：字段缺、类型错、上次那台机器分辨率大得多，一律回到能用的状态。
 * 容器尺寸拿不到（首帧 0）时不夹几何，等容器量出来再夹。
 */
export function normalizePlacement(raw: unknown, containerW: number, containerH: number): ReaderPlacement {
  const fallback = defaultPlacement(containerW, containerH);
  if (!raw || typeof raw !== 'object') return fallback;
  const r = raw as { mode?: unknown; float?: unknown };
  const mode = r.mode === 'float' ? 'float' : 'docked';
  const f = r.float as Partial<ReaderFloat> | undefined;
  const nums = [f?.x, f?.y, f?.w, f?.h];
  if (!f || nums.some(n => typeof n !== 'number' || !Number.isFinite(n))) {
    return { mode, float: fallback.float };
  }
  return { mode, float: clampFloat(f as ReaderFloat, containerW, containerH) };
}
