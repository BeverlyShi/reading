/**
 * agentSessionUiStore.ts — 多 Session 面板的界面状态
 *
 * 边界（与 agentShellStore 同一条纪律）：**不持有任何消息数据**。这里只有
 * 「列表缓存 / 谁在跑 / 谁有未读 / 临时会话 / 各会话草稿」这类界面态；消息与历史仍归
 * useChatPanel + aiChatService，会话本体归 sessionStore。
 *
 * 当前选中的 Session 也不在这里：它在服务层的 activeSession（appEntry 组装任务时要读），
 * UI 侧一律走 useActiveSessionId / setActiveSessionId，不在 store 里存第二份。
 */

import { create } from 'zustand';
import { listSessions, type AgentSessionMeta } from '@/services/agentV2/persistence/sessionStore';

/**
 * 临时会话的本地 id：沿用 sessionStore.newSessionId 的形状（那个函数是私有的，
 * 不为一个 id 生成器把它导出）。首条消息发送时以同一个 id 落库，UI 无需换键。
 */
function newTempSessionId(): string {
  return `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

interface AgentSessionUiStore {
  /** 会话列表缓存（listSessions 的结果，按最近活跃倒序）；DB 不可用时是空数组 */
  sessions: AgentSessionMeta[];
  /** 临时会话 id：已选中但还没写库（首条消息发送前）；null = 当前不在临时态 */
  tempSessionId: string | null;
  /** 正在跑的那一轮属于哪个会话；null = 没有进行中的轮次 */
  runningSessionId: string | null;
  /** 后台跑完但用户还没回去看的会话 id */
  unread: Set<string>;
  /** 各会话的输入框草稿（只在内存，不落库） */
  drafts: Record<string, string>;

  /** 重新拉一遍列表并返回它——调用方常要拿着新列表立刻决定落点（如删完当前会话） */
  refreshSessions: () => Promise<AgentSessionMeta[]>;
  /** 起一个临时会话（不写库），返回它的 id 供调用方 setActiveSessionId */
  beginTempSession: () => string;
  /** 临时态结束：首条消息已落库，或用户切走了从没发过消息的临时会话 */
  clearTempSession: () => void;
  setRunningSession: (id: string | null) => void;
  markUnread: (id: string) => void;
  clearUnread: (id: string) => void;
  setDraft: (id: string, text: string) => void;
  /** 会话被删：草稿一起清掉，否则同名新会话会捡到上一个的残留 */
  dropSession: (id: string) => void;
}

export const useAgentSessionUiStore = create<AgentSessionUiStore>((set, get) => ({
  sessions: [],
  tempSessionId: null,
  runningSessionId: null,
  unread: new Set(),
  drafts: {},

  refreshSessions: async () => {
    const sessions = await listSessions();
    set({ sessions });
    return sessions;
  },

  beginTempSession: () => {
    const id = newTempSessionId();
    set({ tempSessionId: id });
    return id;
  },

  clearTempSession: () => set(s => (s.tempSessionId === null ? s : { tempSessionId: null })),

  setRunningSession: (runningSessionId) =>
    set(s => (s.runningSessionId === runningSessionId ? s : { runningSessionId })),

  markUnread: (id) => set(s => (s.unread.has(id) ? s : { unread: new Set(s.unread).add(id) })),

  clearUnread: (id) => set(s => {
    if (!s.unread.has(id)) return s;
    const next = new Set(s.unread);
    next.delete(id);
    return { unread: next };
  }),

  setDraft: (id, text) => set(s => (s.drafts[id] === text ? s : { drafts: { ...s.drafts, [id]: text } })),

  dropSession: (id) => {
    const s = get();
    const next: Partial<AgentSessionUiStore> = {
      sessions: s.sessions.filter(item => item.id !== id),
    };
    if (s.unread.has(id)) {
      const unread = new Set(s.unread);
      unread.delete(id);
      next.unread = unread;
    }
    if (id in s.drafts) {
      const drafts = { ...s.drafts };
      delete drafts[id];
      next.drafts = drafts;
    }
    if (s.tempSessionId === id) next.tempSessionId = null;
    if (s.runningSessionId === id) next.runningSessionId = null;
    set(next as AgentSessionUiStore);
  },
}));
