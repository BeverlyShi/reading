/**
 * agentShellStore.ts — 全局 Agent 外壳状态（悬浮球 + 右侧浮层面板）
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
 */

import { create } from 'zustand';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import type { CanvasScope } from '@/services/canvasService';
import type { Book } from '@/types/book';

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

interface AgentShellStore {
  open: boolean;
  /** 固定：点击面板外部不再关闭（默认不固定，随手点别处就收起） */
  pinned: boolean;
  runState: AgentRunState;
  env: AgentEnv | null;
  /** 待注入输入框的上下文（阅读页「启发」划线送来的原文） */
  pendingContext: string | null;
  /** 当前页面接住「跳到原文这一处」的回调；无人注册则引用不可跳 */
  citationJump: ((citation: Citation) => void) | null;

  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  togglePin: () => void;
  setRunState: (state: AgentRunState) => void;
  publishEnv: (env: AgentEnv) => void;
  clearEnv: () => void;
  setPendingContext: (text: string) => void;
  /** 取走并清空——上下文只注入一次，重开面板不该又冒出上次那段划线 */
  consumePendingContext: () => string | null;
  /** 注册引用跳转回调，返回注销函数（重复注销幂等，且不会误清后来者） */
  registerCitationJump: (fn: (citation: Citation) => void) => () => void;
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
  env: null,
  pendingContext: null,
  citationJump: null,

  openPanel: () => set({ open: true }),
  closePanel: () => set({ open: false }),
  togglePanel: () => set(s => ({ open: !s.open })),
  togglePin: () => set(s => ({ pinned: !s.pinned })),

  setRunState: (runState) => set(s => (s.runState === runState ? s : { runState })),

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
}));
