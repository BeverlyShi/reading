/**
 * agentShellStore.ts — 全局 Agent 外壳状态（悬浮球 + 浮层/侧栏面板）
 *
 * 助手从「各页自带的一栏」升级成全局常驻浮层：开合、运行态、当前环境都收在这里，
 * 页面只负责「发布自己是什么环境」（publishEnv）与「接住引用跳转」（registerCitationJump），
 * 不再各自持有一份面板 state。
 *
 * 边界：
 * - 面板内容常驻挂载（关闭只是隐藏），故本 store 不持有对话数据；researchTimelines 仍在
 *   useChatStream 内部，runState 只是「悬浮球状态点」需要的最小投影。
 * - publishEnv 按关键字段值比对短路：页面 effect 里的对象字面量每次渲染都是新引用，
 *   不短路会让 ChatPanel 的 bookCtx/convKey 跟着抖动。
 * - 面板宽度不在这儿：它继续由 GlobalAgentDock 用 `ws_agent_width` 落库，float 与 dock 共用一份。
 */

import { create } from 'zustand';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';
import { clampBall, defaultBallPos, type DockSide } from '@/components/ChatPanel/anchorGeometry';

export type AgentEnvKind = 'bookshelf' | 'workspace' | 'reader';

/** 当前页面提供给助手的环境：谁在被读、在哪个研究范围里、提炼往哪块画布落 */
export interface AgentEnv {
  kind: AgentEnvKind;
  /** 对话锚点书；书架页缺席 */
  book?: Book;
  /** 阅读页当前章节名（喂 Agent 的当前位置） */
  currentChapter?: string;
  /** 研究范围（多书主题情境）；单书镜头 / 书架页缺席 */
  researchScope?: ResearchScope;
  /** 画布范围：缺席 = 本页没有画布镜头，提炼类动作整体隐藏 */
  canvasScope?: CanvasScope;
  /** 空主题空状态里的「去导入内容」入口 */
  onImport?: () => void;
}

/** 运行态：悬浮球状态点用（面板关着也要看得见「还在跑 / 已跑完」） */
export type AgentRunState = 'idle' | 'running' | 'done';

/**
 * 助手锚点：球和面板同读同写这一份，位置在两者之间才是连续的
 * （关掉面板，球就在面板刚才那儿；拖走球，面板下次就从那儿长出来）。
 * - float：x/y 是球心视口坐标，面板几何由 anchorGeometry.floatRect 推导
 * - dock：贴左/右视口边缘的常驻侧栏，正文经 --agent-dock-l/-r 真实让位
 */
export type AgentAnchor =
  | { mode: 'float'; x: number; y: number }
  | { mode: 'dock'; side: DockSide };

/** 锚点持久化钥匙。open 不持久化——刷新后面板是关着的（保持现状） */
const ANCHOR_KEY = 'agent.anchor';

/** 默认锚点：右下角浮动 */
export function defaultAnchor(): AgentAnchor {
  return { mode: 'float', ...defaultBallPos(window.innerWidth, window.innerHeight) };
}

/**
 * 读持久化锚点，坏数据一律回默认值（手改过 localStorage、旧版本字段、换机器换分辨率都算）。
 * 导出供 store 初始化与单测共用。
 */
export function readPersistedAnchor(): AgentAnchor {
  try {
    const raw = localStorage.getItem(ANCHOR_KEY);
    if (!raw) return defaultAnchor();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultAnchor();
    const a = parsed as { mode?: unknown; x?: unknown; y?: unknown; side?: unknown };
    if (a.mode === 'dock' && (a.side === 'left' || a.side === 'right')) {
      // 存量的左停靠迁到右：左边那条边现在归阅读栏（阅读固定占左、Agent 只能停右），
      // 两块面板都停左会当场互相盖住。停靠偏好本身保留，只是换一侧。
      return { mode: 'dock', side: 'right' };
    }
    if (a.mode === 'float' && typeof a.x === 'number' && Number.isFinite(a.x)
        && typeof a.y === 'number' && Number.isFinite(a.y)) {
      // 上次的坐标可能落在当前视口之外（换了显示器/缩了窗口），读进来就先夹回来
      return { mode: 'float', ...clampBall(a.x, a.y, window.innerWidth, window.innerHeight) };
    }
    return defaultAnchor();
  } catch {
    return defaultAnchor();
  }
}

/** 写盘失败（隐私模式/配额满）不该连带把交互拖崩，静默吞掉 */
function writeAnchor(anchor: AgentAnchor): void {
  try {
    localStorage.setItem(ANCHOR_KEY, JSON.stringify(anchor));
  } catch {
    // ignore
  }
}

interface AgentShellStore {
  open: boolean;
  /** 固定：点击面板外部不再关闭（默认不固定，随手点别处就收起） */
  pinned: boolean;
  runState: AgentRunState;
  /** 球与面板共用的位置来源（持久化） */
  anchor: AgentAnchor;
  env: AgentEnv | null;
  /** 待注入输入框的上下文（阅读页「启发」划线送来的原文） */
  pendingContext: string | null;
  /** 当前页面接住「跳到原文这一处」的回调；无人注册则引用不可跳 */
  citationJump: ((citation: Citation) => void) | null;
  /**
   * 「打开这本书（阅读器 + 画布）」的回调，由 App.tsx 单点注册——导航栈不是全局 store，
   * 而助手浮层挂在栈外面，只能回调注入（同 citationJump 的连线方式）。
   * 无人注册时对话内的书卡片降级为不可点。
   */
  bookOpen: ((bookId: string) => void) | null;

  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  togglePin: () => void;
  setRunState: (state: AgentRunState) => void;
  /**
   * 拖动过程中高频调用（每次 mousemove 一发），**只改内存不落盘**——
   * 与 ResizeHandle 同一口径：过程态不写盘，松手时由 commitAnchor 提交一次。
   */
  setAnchor: (anchor: AgentAnchor) => void;
  /** 拖动松手时落盘当前锚点（dockTo / undock 自带落盘，不需要再调） */
  commitAnchor: () => void;
  /** 吸附成侧栏：停靠即展开（松手就该看见面板，不需要再点一下） */
  dockTo: (side: DockSide) => void;
  /** 还原成浮窗；坐标由调用方按当前面板 rect 给，面板不会「跳」到别处 */
  undock: (x: number, y: number) => void;
  publishEnv: (env: AgentEnv) => void;
  clearEnv: () => void;
  setPendingContext: (text: string) => void;
  /** 取走并清空——上下文只注入一次，重开面板不该又冒出上次那段划线 */
  consumePendingContext: () => string | null;
  /** 注册引用跳转回调，返回注销函数（重复注销幂等，且不会误清后来者） */
  registerCitationJump: (fn: (citation: Citation) => void) => () => void;
  /** 注册「打开这本书」回调，返回注销函数（同上口径） */
  registerBookOpen: (fn: (bookId: string) => void) => () => void;
}

/** 关键字段值相等 = 同一个环境（onImport 这类回调引用不参与比对） */
function sameEnv(a: AgentEnv | null, b: AgentEnv): boolean {
  if (!a) return false;
  return a.kind === b.kind
    && a.book?.id === b.book?.id
    && (a.currentChapter ?? '') === (b.currentChapter ?? '')
    && a.canvasScope?.kind === b.canvasScope?.kind
    && a.canvasScope?.id === b.canvasScope?.id
    && a.researchScope?.projectId === b.researchScope?.projectId
    && a.researchScope?.topicName === b.researchScope?.topicName
    && a.researchScope?.focusBookId === b.researchScope?.focusBookId
    && (a.researchScope?.books ?? []).map(x => x.id).join(',')
       === (b.researchScope?.books ?? []).map(x => x.id).join(',');
}

export const useAgentShellStore = create<AgentShellStore>((set, get) => ({
  open: false,
  pinned: false,
  runState: 'idle',
  anchor: readPersistedAnchor(),
  env: null,
  pendingContext: null,
  citationJump: null,
  bookOpen: null,

  openPanel: () => set({ open: true }),
  closePanel: () => set({ open: false }),
  togglePanel: () => set(s => ({ open: !s.open })),
  togglePin: () => set(s => ({ pinned: !s.pinned })),

  setRunState: (runState) => set(s => (s.runState === runState ? s : { runState })),

  setAnchor: (anchor) => set({ anchor }),

  commitAnchor: () => writeAnchor(get().anchor),

  dockTo: (side) => {
    const anchor: AgentAnchor = { mode: 'dock', side };
    writeAnchor(anchor);
    set({ anchor, open: true });
  },

  undock: (x, y) => {
    const anchor: AgentAnchor = { mode: 'float', ...clampBall(x, y, window.innerWidth, window.innerHeight) };
    writeAnchor(anchor);
    set({ anchor });
  },

  publishEnv: (env) => {
    if (sameEnv(get().env, env)) return;
    set({ env });
  },

  clearEnv: () => set({ env: null }),

  setPendingContext: (text) => set({ pendingContext: text }),

  consumePendingContext: () => {
    const { pendingContext } = get();
    if (pendingContext === null) return null;
    set({ pendingContext: null });
    return pendingContext;
  },

  registerCitationJump: (fn) => {
    set({ citationJump: fn });
    return () => {
      // 只有「自己还挂着」才清：页面切换时新页面已经注册过，旧页面的注销不能把它顶掉
      if (get().citationJump === fn) set({ citationJump: null });
    };
  },

  registerBookOpen: (fn) => {
    set({ bookOpen: fn });
    return () => {
      if (get().bookOpen === fn) set({ bookOpen: null });
    };
  },
}));
