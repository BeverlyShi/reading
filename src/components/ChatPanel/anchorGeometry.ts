/**
 * anchorGeometry.ts — 全局 Agent 锚点几何（纯函数，零 DOM 依赖）
 *
 * 悬浮球与面板共读一份锚点（agentShellStore 的 `anchor`），「球在哪 → 面板长在哪」全靠本文件
 * 推导：视口尺寸一律当参数传进来，函数里不碰 window，几何才单测得动。
 *
 * 两条几何直觉（照抄原型 prototypes/agent-anchor-dock-demo）：
 * - 面板永远朝屏幕内侧长：球在左半屏就向右长、右半屏向左长；上半屏向下长、下半屏向上长；
 *   `transformOrigin` 取球所在那个角，开合动画读起来就是「从球那儿长出来」。
 * - 拖到右边缘带（SNAP）即预告停靠；窄于 DOCK_MIN_VW 的视口没有侧栏的立足之地，不给停靠。
 *   左边缘不再吸附：左边那条留给阅读栏（阅读固定占左、Agent 只能停右，评审决策），
 *   两块面板抢同一条边会互相盖住，索性从几何层面就分家。
 *
 * 宽和高都是用户可调的一维：`floatRect` 只负责摆位，尺寸一律由调用方（GlobalAgentDock）传进来。
 * 高度的合法区间见 maxFloatHeight / minFloatHeight——上限就是「面板长满了能有多高」，下限取其一半。
 * 面板贴着球那个角长，所以钉死的是球所在的两条边，能拖的只有对面两条（返回值的 freeX / freeY）。
 */

/** 悬浮球直径（与 GlobalAgentLauncher 的 h-14 w-14 同口径） */
export const BALL = 56;
/** 球的默认边距（对齐原先 `right-6 bottom-6` 的观感） */
export const BALL_INSET = 24;
/** 浮窗形态的目标高度，视口不够高时按视口收 */
export const FLOAT_H = 720;
/**
 * 矮视口下浮窗最多占视口高度的比例。上限若取满 vh - MARGIN*2，面板会顶天立地：
 * 上下只剩 12px 的缝（底下正文漏出来像裂缝），且 top 的夹取区间收成一个点，垂直拖动完全失效。
 * 收到 85% 才同时留得住呼吸留白和拖动余地。
 */
export const FLOAT_MAX_VH_RATIO = 0.85;
/** 浮窗离视口边缘的最小留白 */
export const MARGIN = 12;
/**
 * 浮窗顶部让位：工作台顶栏 h-11(44px) 是 z-50，压在 z-40 的面板之上——浮窗要是钻到它底下，
 * 顶栏底边线会横在面板上，拖动把手（标题栏）也被盖住点不到。顶边一律停在顶栏下沿 + MARGIN。
 */
export const FLOAT_TOP_INSET = 44 + MARGIN;
/** 吸附带宽度：拖动中指针进入即预告「松手停靠为侧栏」 */
export const SNAP = 56;
/** 超过此位移才算拖动——不到阈值仍算点击，「挪一下球」不能把面板顺手开了 */
export const DRAG_THRESHOLD = 8;
/** 停靠门槛：视口窄于此值一律不给停靠（挤完正文就没地方了） */
export const DOCK_MIN_VW = 640;

export type DockSide = 'left' | 'right';

/** 球心视口坐标（锚点 float 分支的坐标口径，也是面板几何的推导起点） */
export interface BallPoint {
  x: number;
  y: number;
}

export interface FloatRect {
  left: number;
  top: number;
  width: number;
  height: number;
  /** 球所在的那个角，如 'bottom right' */
  transformOrigin: string;
  /** 自由的横向边（球所在那侧钉死，面板朝对面长）：向右长 → 右边自由 */
  freeX: 'left' | 'right';
  /** 自由的纵向边：向下长 → 下边自由 */
  freeY: 'top' | 'bottom';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(v, max));
}

/**
 * 浮窗高度上限：面板长满了能有多高——FLOAT_H 与视口两条约束取更小者，也是用户能拖到的最高。
 */
export function maxFloatHeight(vh: number): number {
  return Math.min(FLOAT_H, vh - FLOAT_TOP_INSET - MARGIN, Math.round(vh * FLOAT_MAX_VH_RATIO));
}

/** 浮窗高度下限：上限的一半（再矮就装不下一轮问答了） */
export function minFloatHeight(vh: number): number {
  return Math.round(maxFloatHeight(vh) / 2);
}

/** 把用户拖出来 / 存下来的高度夹回当前视口的合法区间 */
export function clampFloatHeight(h: number, vh: number): number {
  const max = maxFloatHeight(vh);
  return clamp(h, Math.min(minFloatHeight(vh), max), max);
}

/**
 * float 形态：由球心推导浮窗矩形。水平/垂直各按半屏翻转方向，最后夹回视口。
 * width / height 都由调用方给（已各自夹取过），本函数只摆位。
 * 面板比视口还宽/高时 max 会小于 min，故上界再兜一层 Math.max——夹取绝不返回负坐标。
 */
export function floatRect(anchor: BallPoint, width: number, height: number, vw: number, vh: number): FloatRect {
  const toRight = anchor.x < vw / 2;
  const toBottom = anchor.y < vh / 2;
  const left = toRight ? anchor.x - BALL / 2 : anchor.x + BALL / 2 - width;
  const top = toBottom ? anchor.y - BALL / 2 : anchor.y + BALL / 2 - height;
  return {
    left: clamp(left, MARGIN, Math.max(MARGIN, vw - width - MARGIN)),
    top: clamp(top, FLOAT_TOP_INSET, Math.max(FLOAT_TOP_INSET, vh - height - MARGIN)),
    width,
    height,
    transformOrigin: `${toBottom ? 'top' : 'bottom'} ${toRight ? 'left' : 'right'}`,
    freeX: toRight ? 'right' : 'left',
    freeY: toBottom ? 'bottom' : 'top',
  };
}

/**
 * 拖动中的吸附判定：指针进右边缘带即停靠，窄屏与其余位置返回 null。
 * 左边缘不吸附——那条边留给阅读栏（见文件头）。DockSide 仍保留 'left'：存量偏好要能读回来，
 * 停靠渲染也照常支持，只是没有任何入口再产生它。
 */
export function snapSide(clientX: number, vw: number): DockSide | null {
  if (vw < DOCK_MIN_VW) return null;
  if (clientX >= vw - SNAP) return 'right';
  return null;
}

/**
 * 停靠且面板关着时球停哪：该侧边缘、垂直居中。
 * 停靠偏好不因关闭而丢，球就是「以侧栏形态再展开」的入口——绝不能出现没有任何入口的状态。
 */
export function parkedBallPos(side: DockSide, vw: number, vh: number): BallPoint {
  return {
    x: side === 'left' ? MARGIN + BALL / 2 : vw - MARGIN - BALL / 2,
    y: vh / 2,
  };
}

/** 球心夹回视口（球整体可见即可，不留额外边距，与原型同口径） */
export function clampBall(x: number, y: number, vw: number, vh: number): BallPoint {
  return {
    x: clamp(x, BALL / 2, Math.max(BALL / 2, vw - BALL / 2)),
    y: clamp(y, BALL / 2, Math.max(BALL / 2, vh - BALL / 2)),
  };
}

/** 默认球位：右下角（与原先 `right-6 bottom-6` 同一处） */
export function defaultBallPos(vw: number, vh: number): BallPoint {
  return clampBall(vw - BALL_INSET - BALL / 2, vh - BALL_INSET - BALL / 2, vw, vh);
}
