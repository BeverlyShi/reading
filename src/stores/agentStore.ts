/**
 * agentStore.ts — 内置助手面板的状态：当前对话的消息块、在不在跑、等用户回答的确认/提问、会话列表。
 *
 * 消息是一串「块」，按事件到达的顺序排：用户一句、思考、回复文字、活动行、页面卡片、确认条、问卷、
 * 分隔线、报错、填 key 卡。渲染时再按轮分组（页面卡片收到每轮末尾）。
 * 会话第一次发话时才开（agent_start），换会话、新对话会先关掉旧的。
 */

import { create } from 'zustand';
import type {
  AgentHistoryItem,
  AgentModelId,
  AgentSessionInfo,
  AskAnswer,
  AskQuestion,
  PageChange,
  WenjiEvent,
} from '@reading/core/agent';
import {
  AgentMissingKeyError,
  answerAgent,
  closeAgent,
  deleteAgentSession,
  getAgentAllowBash,
  getAgentModel,
  listAgentSessions,
  onAgentEvent,
  renameAgentSession,
  saveAgentModel,
  sendToAgent,
  setAgentModel,
  startAgent,
  stopAgent,
} from '@/services/agentService';

export type AgentBlock =
  | { kind: 'user'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; tool: string; args: Record<string, unknown>; status: 'running' | 'ok' | 'error'; error?: string }
  | { kind: 'page'; change: PageChange }
  | { kind: 'confirm'; id: string; command: string; answer?: boolean }
  | { kind: 'question'; id: string; questions: AskQuestion[]; answers?: AskAnswer[] | null; done?: boolean }
  | { kind: 'compaction'; status: 'running' | 'done' | 'error' }
  | { kind: 'retry'; attempt: number; max: number }
  | { kind: 'error'; errorKind: 'quota' | 'network' | 'other'; message: string }
  | { kind: 'needKey'; invalid: boolean }
  | { kind: 'stopped' };

interface AgentState {
  panelOpen: boolean;
  view: 'chat' | 'history';
  blocks: AgentBlock[];
  busy: boolean;
  sessionPath: string | null;
  /** 这次会话开着时用的「执行命令」开关；设置改了下次发话时重开会话 */
  sessionAllowBash: boolean | null;
  title: string | null;
  model: AgentModelId;
  sessions: AgentSessionInfo[];
  /** 发出去但因缺 key 没跑成的那句，填完 key 自动重发 */
  pendingText: string | null;

  init(): Promise<void>;
  setPanelOpen(open: boolean): void;
  setView(view: 'chat' | 'history'): void;
  send(text: string): Promise<void>;
  stop(): Promise<void>;
  answerConfirm(id: string, allow: boolean): void;
  answerQuestion(id: string, answers: AskAnswer[] | null): void;
  chooseModel(model: AgentModelId): Promise<void>;
  newChat(): Promise<void>;
  refreshSessions(): Promise<void>;
  openSession(path: string): Promise<void>;
  renameSession(path: string, name: string): Promise<void>;
  deleteSession(path: string): Promise<void>;
  /** 填好 key 之后：重开会话，把没发出去的那句再发一次 */
  retryAfterKey(): Promise<void>;
}

function historyToBlocks(items: AgentHistoryItem[]): AgentBlock[] {
  const blocks: AgentBlock[] = [];
  for (const it of items) {
    if (it.kind === 'user') blocks.push({ kind: 'user', text: it.text });
    else if (it.kind === 'assistant') {
      if (it.thinking) blocks.push({ kind: 'thinking', text: it.thinking });
      if (it.text) blocks.push({ kind: 'text', text: it.text });
    } else if (it.kind === 'tool') {
      if (it.tool === 'ask_user') continue;
      blocks.push({ kind: 'tool', id: it.id, tool: it.tool, args: it.args, status: it.ok ? 'ok' : 'error', error: it.error });
    } else if (it.kind === 'page') blocks.push({ kind: 'page', change: it.change });
    else blocks.push({ kind: 'compaction', status: 'done' });
  }
  return blocks;
}

/** 一个事件 → 改消息块（不可变更新） */
function applyEvent(blocks: AgentBlock[], e: WenjiEvent): AgentBlock[] {
  const last = blocks[blocks.length - 1];
  switch (e.type) {
    case 'text':
    case 'thinking': {
      const kind = e.type;
      if (last?.kind === kind) return [...blocks.slice(0, -1), { kind, text: last.text + e.delta }];
      return [...blocks.filter(b => b.kind !== 'retry'), { kind, text: e.delta }];
    }
    case 'tool_start':
      // ask_user 自己出问卷，不再多一条活动行
      if (e.tool === 'ask_user') return blocks;
      return [...blocks, { kind: 'tool', id: e.id, tool: e.tool, args: e.args, status: 'running' }];
    case 'tool_end':
      return blocks.map(b => (b.kind === 'tool' && b.id === e.id ? { ...b, status: e.ok ? 'ok' : 'error', error: e.error } : b));
    case 'page_change':
      return [...blocks, { kind: 'page', change: e.change }];
    case 'confirm_request':
      return [...blocks, { kind: 'confirm', id: e.id, command: e.command }];
    case 'question':
      return [...blocks, { kind: 'question', id: e.id, questions: e.questions }];
    case 'compaction_start':
      return [...blocks, { kind: 'compaction', status: 'running' }];
    case 'compaction_end':
      return blocks.map(b => (b.kind === 'compaction' && b.status === 'running' ? { ...b, status: e.ok ? 'done' : 'error' } : b));
    case 'retry':
      return [...blocks.filter(b => b.kind !== 'retry'), { kind: 'retry', attempt: e.attempt, max: e.maxAttempts }];
    case 'error':
      if (e.kind === 'missing_key' || e.kind === 'invalid_key') return [...blocks, { kind: 'needKey', invalid: e.kind === 'invalid_key' }];
      return [...blocks, { kind: 'error', errorKind: e.kind, message: e.message }];
    case 'done': {
      // 没回答的确认/提问随这一轮结束作废；还在转的活动行算没跑完
      const settled = blocks
        .filter(b => b.kind !== 'retry')
        .map(b => {
          if (b.kind === 'tool' && b.status === 'running') return { ...b, status: 'error' as const };
          if (b.kind === 'confirm' && b.answer === undefined) return { ...b, answer: false };
          if (b.kind === 'question' && !b.done) return { ...b, done: true, answers: null };
          return b;
        });
      return e.aborted ? [...settled, { kind: 'stopped' }] : settled;
    }
  }
}

let listening = false;

export const useAgentStore = create<AgentState>((set, get) => {
  const ensureSession = async (): Promise<void> => {
    const allowBash = await getAgentAllowBash();
    const { sessionPath, sessionAllowBash, model } = get();
    if (sessionPath && sessionAllowBash === allowBash) return;
    const started = await startAgent({ open: sessionPath ?? undefined, model, allowBash });
    set({ sessionPath: started.sessionPath, sessionAllowBash: allowBash });
  };

  return {
    panelOpen: false,
    view: 'chat',
    blocks: [],
    busy: false,
    sessionPath: null,
    sessionAllowBash: null,
    title: null,
    model: 'deepseek-flash',
    sessions: [],
    pendingText: null,

    async init() {
      if (listening) return;
      listening = true;
      set({ model: await getAgentModel() });
      await onAgentEvent(e => {
        set(s => {
          const next: Partial<AgentState> = { blocks: applyEvent(s.blocks, e) };
          if (e.type === 'done') next.busy = false;
          if (e.type === 'error' && (e.kind === 'missing_key' || e.kind === 'invalid_key')) {
            const lastUser = [...s.blocks].reverse().find(b => b.kind === 'user');
            next.pendingText = lastUser?.kind === 'user' ? lastUser.text : null;
          }
          return next;
        });
      });
    },

    setPanelOpen(open) {
      set({ panelOpen: open });
    },

    setView(view) {
      set({ view });
      if (view === 'history') void get().refreshSessions();
    },

    async send(raw) {
      const text = raw.trim();
      if (!text) return;
      const { busy, title } = get();
      set(s => ({
        blocks: [...s.blocks.filter(b => b.kind !== 'needKey'), { kind: 'user', text }],
        title: title ?? text,
        busy: true,
        pendingText: null,
      }));
      if (busy) {
        // 生成中再发：核心按「做完这步再插进来」处理
        await sendToAgent(text).catch(() => {});
        return;
      }
      try {
        await ensureSession();
        await sendToAgent(text);
      } catch (e) {
        if (e instanceof AgentMissingKeyError) {
          set(s => ({ busy: false, pendingText: text, blocks: [...s.blocks, { kind: 'needKey', invalid: false }] }));
        } else {
          const message = e instanceof Error ? e.message : String(e);
          set(s => ({ busy: false, blocks: [...s.blocks, { kind: 'error', errorKind: 'other', message }] }));
        }
      }
    },

    async stop() {
      await stopAgent().catch(() => {});
    },

    answerConfirm(id, allow) {
      set(s => ({ blocks: s.blocks.map(b => (b.kind === 'confirm' && b.id === id ? { ...b, answer: allow } : b)) }));
      void answerAgent(id, allow).catch(() => {});
    },

    answerQuestion(id, answers) {
      set(s => ({ blocks: s.blocks.map(b => (b.kind === 'question' && b.id === id ? { ...b, answers, done: true } : b)) }));
      void answerAgent(id, answers).catch(() => {});
    },

    async chooseModel(model) {
      set({ model });
      void saveAgentModel(model).catch(() => {});
      if (get().sessionPath) await setAgentModel(model).catch(() => {});
    },

    async newChat() {
      if (get().busy) await get().stop();
      await closeAgent().catch(() => {});
      set({ blocks: [], busy: false, sessionPath: null, sessionAllowBash: null, title: null, pendingText: null, view: 'chat' });
    },

    async refreshSessions() {
      const sessions = await listAgentSessions().catch(() => [] as AgentSessionInfo[]);
      set({ sessions });
    },

    async openSession(path) {
      if (get().busy) await get().stop();
      const allowBash = await getAgentAllowBash();
      try {
        const started = await startAgent({ open: path, model: get().model, allowBash });
        const info = get().sessions.find(s => s.path === path);
        set({
          blocks: historyToBlocks(started.history),
          sessionPath: started.sessionPath,
          sessionAllowBash: allowBash,
          title: info?.title ?? null,
          busy: false,
          view: 'chat',
        });
      } catch (e) {
        if (e instanceof AgentMissingKeyError) {
          set({ view: 'chat', blocks: [{ kind: 'needKey', invalid: false }] });
          return;
        }
        throw e;
      }
    },

    async renameSession(path, name) {
      await renameAgentSession(path, name);
      if (get().sessionPath === path) set({ title: name });
      await get().refreshSessions();
    },

    async deleteSession(path) {
      await deleteAgentSession(path);
      if (get().sessionPath === path) {
        set({ blocks: [], sessionPath: null, sessionAllowBash: null, title: null, busy: false });
      }
      await get().refreshSessions();
    },

    async retryAfterKey() {
      const { pendingText, sessionPath } = get();
      // key 是开会话时读的：强制重开
      set({ sessionAllowBash: null, sessionPath });
      set(s => ({ blocks: s.blocks.filter(b => b.kind !== 'needKey') }));
      if (pendingText) {
        // send 会再加一条用户消息：把原来那条先去掉
        set(s => {
          const idx = s.blocks.map(b => b.kind === 'user' && b.text === pendingText).lastIndexOf(true);
          return { blocks: idx >= 0 ? s.blocks.filter((_, i) => i !== idx) : s.blocks };
        });
        await get().send(pendingText);
      } else {
        await ensureSession().catch(() => {});
      }
    },
  };
});
