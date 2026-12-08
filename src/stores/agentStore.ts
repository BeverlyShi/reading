/**
 * agentStore.ts — 内置助手面板的状态：当前对话的消息块、在不在跑、等用户回答的确认/提问、会话列表。
 *
 * 消息是一串「块」，按事件到达的顺序排：用户一句、思考、回复文字、活动行、页面卡片、确认条、问卷、
 * 分隔线、报错、填 key 卡。渲染时再按轮分组（页面卡片收到每轮末尾）。
 * 会话第一次发话时才开（agent_start），换会话、新对话会先关掉旧的。
 * 输入框里还没发的附件（drafts）也放这里：面板收起再打开、换对话都还在；当前模型读不了的一开始就不收，记进 rejects。
 *
 * 流式增量（text / thinking 的 delta）按帧合批：一帧里到的增量攒着，下一帧一次写进 blocks，
 * 界面一帧最多重渲一次；其他事件到达前先把攒着的写进去，保证顺序不乱。
 */

import { create } from 'zustand';
import {
  AGENT_IMAGE_MAX_BYTES,
  AGENT_FILE_MAX_BYTES,
  AGENT_MAX_ATTACHMENTS,
  attachmentKind,
  modelCanRead,
  type AgentAttachment,
  type AgentAttachmentKind,
  type AgentContext,
  type AgentHistoryItem,
  type AgentModelId,
  type AgentQuote,
  type AgentSessionInfo,
  type AskAnswer,
  type AskQuestion,
  type PageChange,
  type WenjiEvent,
} from '@reading/core/agent';
import type { ResultBinding } from '@reading/core/assessment';
import i18n from '@/i18n';
import { localFileUrl } from '@/platform';
import {
  convertAttachmentText,
  removeAttachment,
  storeAttachment,
  type AttachmentSource,
} from '@/services/agentAttachments';
import {
  AGENT_MODEL_LABELS,
  AgentMissingKeyError,
  answerAgent,
  closeAgent,
  deleteAgentSession,
  getAgentModel,
  listAgentSessions,
  noteToAgent,
  onAgentEvent,
  renameAgentSession,
  saveAgentModel,
  sendToAgent,
  setAgentModel,
  startAgent,
  stopAgent,
} from '@/services/agentService';
import { writeBoundResult } from '@/services/agent/boundResults';
import { useWikiStore } from '@/stores/wikiStore';
import { findAssessmentTarget, sameBinding, UNIT_ASSESSMENT_SKILL } from '@/services/agent/assessmentBinding';
import { skillText, splitSkillText, toWireText, typedSkillText } from '@/services/agent/slashSkills';

export type AgentBlock =
  /** images：能直接显示的地址；files：图片以外的附件；skill：开头点名的技能 id（text 是技能词后面的话） */
  /** context：模块打开对话时附带的数据，消息上只显示说明行 */
  | { kind: 'user'; text: string; skill?: string; images?: string[]; files?: AgentAttachment[]; quote?: AgentQuote; context?: { label: string } }
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  /** progress：命令跑着时输出的最新一行（下载进度等），跑完清掉 */
  | { kind: 'tool'; id: string; tool: string; args: Record<string, unknown>; status: 'running' | 'ok' | 'error'; error?: string; progress?: string }
  | { kind: 'page'; change: PageChange }
  /** answer：true 允许、false 拒绝、'session' 本次对话都允许；allowAll = 能选「本次对话都允许」；note = 不是命令时的说明 */
  | { kind: 'confirm'; id: string; command: string; allowAll?: boolean; note?: string; answer?: boolean | 'session' }
  | { kind: 'question'; id: string; questions: AskQuestion[]; answers?: AskAnswer[] | null; done?: boolean }
  | { kind: 'compaction'; status: 'running' | 'done' | 'error' }
  | { kind: 'retry'; attempt: number; max: number }
  | { kind: 'error'; errorKind: 'quota' | 'network' | 'other'; message: string }
  | { kind: 'needKey'; invalid: boolean }
  | { kind: 'stopped' }
  /**
   * 这一轮改了文件（W3 检查点）：末尾出「撤销这一轮」。state：ready 可撤销、working 正在撤、undone 撤完（undoId 可再撤销）；
   * conflicts = 之后又被改过、没动的文件（用户可以点「这些也撤销」带 force 再来一次）
   */
  | { kind: 'checkpoint'; id: string; files: string[]; state: 'ready' | 'working' | 'undone'; undoId?: string | null; conflicts?: string[]; failed?: boolean };

/** 面板收起期间这一轮结束了：球旁留一条结果，打开面板才消失 */
export type AgentOutcome =
  | { kind: 'done' }
  | { kind: 'page'; action: 'create' | 'edit'; title: string }
  | { kind: 'error' }
  | { kind: 'needKey' };

/** 最近一轮（最后一条用户消息之后）怎么收的尾 */
function turnOutcome(blocks: AgentBlock[]): AgentOutcome {
  let start = blocks.length;
  while (start > 0 && blocks[start - 1].kind !== 'user') start--;
  const turn = blocks.slice(start);
  if (turn.some(b => b.kind === 'needKey')) return { kind: 'needKey' };
  if (turn.some(b => b.kind === 'error')) return { kind: 'error' };
  const page = [...turn].reverse().find(b => b.kind === 'page' && b.change.action !== 'delete');
  if (page?.kind === 'page') return { kind: 'page', action: page.change.action === 'create' ? 'create' : 'edit', title: page.change.title };
  return { kind: 'done' };
}

/** 输入框里还没发的附件：uploading = 主进程在存/缩小，processing = PDF/EPUB 在转文字 */
export interface DraftAttachment {
  key: string;
  name: string;
  kind: AgentAttachmentKind;
  status: 'uploading' | 'processing' | 'done';
  att?: AgentAttachment;
  /** 图片缩略图地址 */
  preview?: string;
}

/** 没加进来的文件和原因（输入框上方的提示卡） */
export interface AttachReject {
  name: string;
  reason: string;
  kind?: AgentAttachmentKind;
}

interface AgentState {
  panelOpen: boolean;
  /** 固定：点面板外面不收起（记在本机，下次打开 app 还是固定的） */
  pinned: boolean;
  /** 输入框里还没发出去的字：面板收起再打开还在 */
  draft: string;
  view: 'chat' | 'history';
  blocks: AgentBlock[];
  busy: boolean;
  sessionPath: string | null;
  /** 会话已在助手进程里开好；false 时下次发话重开（换了 key 等） */
  sessionReady: boolean;
  title: string | null;
  model: AgentModelId;
  sessions: AgentSessionInfo[];
  /** 发出去但因缺 key 没跑成的那句（输入框里的写法，带技能词），填完 key 自动重发 */
  pendingText: string | null;
  pendingAttachments: AgentAttachment[];
  pendingQuote: AgentQuote | null;
  pendingContext: AgentContext | null;
  /** 「AI 伴读」带过来、还没发出去的那段（一次一段，新的换掉旧的） */
  quote: AgentQuote | null;
  /** 加一次 = 输入框该抢焦点了（点了 AI 伴读） */
  focusSeq: number;
  drafts: DraftAttachment[];
  rejects: AttachReject[];
  /** 看大图 */
  preview: { src: string; name: string } | null;
  outcome: AgentOutcome | null;

  init(): Promise<void>;
  setPanelOpen(open: boolean): void;
  setPinned(pinned: boolean): void;
  setDraft(draft: string): void;
  setView(view: 'chat' | 'history'): void;
  /** resend：填完 key 重发那句、模块打开对话时带上给定的附件、引用、附带数据（不读输入框里的） */
  send(text: string, resend?: { attachments: AgentAttachment[]; quote: AgentQuote | null; context?: AgentContext | null }): Promise<void>;
  /**
   * 模块打开对话（assistant.chat）：新开一段对话、打开面板、发出这句（可带附带数据）；bind 是这段对话的结果去处。
   * 助手正在回答时抛 AgentBusyError，不排队。返回新会话的会话文件（没开成为 null）
   */
  startChat(request: { text: string; context?: AgentContext | null; bind?: ResultBinding | null }): Promise<string | null>;
  /** 「AI 伴读」：带上这段、打开面板、光标进输入框，不发送 */
  askAbout(quote: AgentQuote): void;
  clearQuote(): void;
  stop(): Promise<void>;
  answerConfirm(id: string, allow: boolean | 'session'): void;
  /** 撤销这一轮改的文件（W3）；undone 时再点 = 撤销那次撤销。force = 之后又被改过、仍要撤的文件 */
  undoCheckpoint(id: string, force?: string[]): Promise<void>;
  answerQuestion(id: string, answers: AskAnswer[] | null): void;
  chooseModel(model: AgentModelId): Promise<void>;
  newChat(): Promise<void>;
  refreshSessions(): Promise<void>;
  openSession(path: string): Promise<void>;
  renameSession(path: string, name: string): Promise<void>;
  deleteSession(path: string): Promise<void>;
  /** 填好 key 之后：重开会话，把没发出去的那句再发一次 */
  retryAfterKey(): Promise<void>;
  addAttachments(sources: AttachmentSource[]): void;
  removeDraft(key: string): void;
  clearRejects(): void;
  setPreview(preview: { src: string; name: string } | null): void;
}

/** 助手正在回答，模块打开对话时不排队 */
export class AgentBusyError extends Error {
  constructor() {
    super('agent busy');
    this.name = 'AgentBusyError';
  }
}

const ta = (key: string, opts?: Record<string, string | number>): string =>
  (i18n.t as (k: string, o?: Record<string, string | number>) => string)(`agent:${key}`, opts);

/** 当前模型读不了时给用户看的原因 */
export function unreadableReason(kind: AgentAttachmentKind, modelLabel: string): string {
  if (kind === 'image') return ta('attach.noImage', { model: modelLabel });
  if (kind === 'video' || kind === 'audio') return ta('attach.noMedia');
  if (kind === 'office') return ta('attach.noOffice');
  return ta('attach.noType');
}

let draftSeq = 0;

function historyToBlocks(items: AgentHistoryItem[]): AgentBlock[] {
  const blocks: AgentBlock[] = [];
  for (const it of items) {
    if (it.kind === 'user') blocks.push({ kind: 'user', text: it.text, ...(it.skill ? { skill: it.skill } : {}), images: it.images, files: it.files, ...(it.quote ? { quote: it.quote } : {}), ...(it.context ? { context: it.context } : {}) });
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
    case 'tool_progress':
      return blocks.map(b => (b.kind === 'tool' && b.id === e.id && b.status === 'running' ? { ...b, progress: e.line } : b));
    case 'tool_end':
      return blocks.map(b => (b.kind === 'tool' && b.id === e.id ? { ...b, status: e.ok ? 'ok' : 'error', error: e.error, progress: undefined } : b));
    case 'page_change':
      return [...blocks, { kind: 'page', change: e.change }];
    case 'confirm_request':
      return [...blocks, { kind: 'confirm', id: e.id, command: e.command, allowAll: e.allowAll, ...(e.note ? { note: e.note } : {}) }];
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
    case 'result':
      // 交回的结果在 init 的监听里写进主题数据（services/agent/boundResults），对话里只留 submit_result 那条活动行
      return blocks;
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
      const ended: AgentBlock[] = e.aborted ? [...settled, { kind: 'stopped' }] : settled;
      return e.checkpoint && e.checkpoint.files.length > 0
        ? [...ended, { kind: 'checkpoint', id: e.checkpoint.id, files: e.checkpoint.files, state: 'ready' }]
        : ended;
    }
  }
}

type DeltaEvent = Extract<WenjiEvent, { type: 'text' | 'thinking' }>;

function isDelta(e: WenjiEvent): e is DeltaEvent {
  return e.type === 'text' || e.type === 'thinking';
}

/** 相邻同类增量并成一条，一帧几十个 token 只拼一次、只复制一次 blocks */
export function coalesceDeltas(events: DeltaEvent[]): DeltaEvent[] {
  const out: DeltaEvent[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (last && last.type === e.type) out[out.length - 1] = { ...last, delta: last.delta + e.delta };
    else out.push(e);
  }
  return out;
}

/** 一串事件依次写进 blocks（合批刷新用） */
export function applyEvents(blocks: AgentBlock[], events: WenjiEvent[]): AgentBlock[] {
  return events.reduce(applyEvent, blocks);
}

const nextFrame: (cb: () => void) => number = typeof requestAnimationFrame === 'function'
  ? cb => requestAnimationFrame(cb)
  : cb => setTimeout(cb, 16) as unknown as number;
const cancelFrame: (id: number) => void = typeof cancelAnimationFrame === 'function'
  ? id => cancelAnimationFrame(id)
  : id => clearTimeout(id);

let listening = false;

const PINNED_KEY = 'agent.panelPinned';
function readPinned(): boolean {
  try { return localStorage.getItem(PINNED_KEY) === '1'; } catch { return false; }
}

export const useAgentStore = create<AgentState>((set, get) => {
  /** 还没写进 blocks 的流式增量（等下一帧） */
  let pendingDeltas: DeltaEvent[] = [];
  let deltaFrame = 0;
  const flushDeltas = () => {
    if (deltaFrame) cancelFrame(deltaFrame);
    deltaFrame = 0;
    if (!pendingDeltas.length) return;
    const events = coalesceDeltas(pendingDeltas);
    pendingDeltas = [];
    set(s => ({ blocks: applyEvents(s.blocks, events) }));
  };
  /** 换对话 / 清空时：攒着的增量属于旧对话，扔掉 */
  const dropDeltas = () => {
    if (deltaFrame) cancelFrame(deltaFrame);
    deltaFrame = 0;
    pendingDeltas = [];
  };
  /** 下一段新对话的结果去处（startChat 设，开会话时交给助手后清掉） */
  let nextBind: ResultBinding | null = null;
  /** 眼下这段对话绑定的结果去处（这边开的才知道；打开的老会话当没有） */
  let sessionBind: ResultBinding | null = null;
  const ensureSession = async (): Promise<void> => {
    const { sessionPath, sessionReady, model } = get();
    if (sessionPath && sessionReady) return;
    const bind = sessionPath ? null : nextBind;
    const started = await startAgent({ open: sessionPath ?? undefined, model, ...(bind ? { bind } : {}) });
    if (bind === nextBind) nextBind = null;
    if (bind) sessionBind = bind;
    set({ sessionPath: started.sessionPath, sessionReady: true });
  };

  return {
    panelOpen: false,
    pinned: readPinned(),
    draft: '',
    view: 'chat',
    blocks: [],
    busy: false,
    sessionPath: null,
    sessionReady: false,
    title: null,
    model: 'deepseek-flash',
    sessions: [],
    pendingText: null,
    pendingAttachments: [],
    pendingQuote: null,
    pendingContext: null,
    quote: null,
    focusSeq: 0,
    drafts: [],
    rejects: [],
    preview: null,
    outcome: null,

    async init() {
      if (listening) return;
      listening = true;
      set({ model: await getAgentModel() });
      await onAgentEvent(e => {
        if (e.type === 'result') {
          // 绑定了结果去处的对话交回了结果：写进主题数据（模块跟着变），对话里不另出卡
          const root = useWikiStore.getState().root;
          if (root) void writeBoundResult(root, e.binding, e.value, e.session).catch(err => console.warn('[submit_result] write failed:', err));
          return;
        }
        if (isDelta(e)) {
          pendingDeltas.push(e);
          if (!deltaFrame) deltaFrame = nextFrame(flushDeltas);
          return;
        }
        flushDeltas();
        set(s => {
          const next: Partial<AgentState> = { blocks: applyEvent(s.blocks, e) };
          if (e.type === 'done') {
            next.busy = false;
            if (!s.panelOpen && !e.aborted) next.outcome = turnOutcome(next.blocks!);
          }
          if (e.type === 'error' && (e.kind === 'missing_key' || e.kind === 'invalid_key')) {
            const lastUser = [...s.blocks].reverse().find(b => b.kind === 'user');
            next.pendingText = lastUser?.kind === 'user' ? typedSkillText(lastUser.skill, lastUser.text) : null;
            next.pendingQuote = lastUser?.kind === 'user' ? lastUser.quote ?? null : null;
          }
          return next;
        });
      });
    },

    askAbout(quote) {
      set(s => ({ quote, panelOpen: true, outcome: null, view: 'chat', focusSeq: s.focusSeq + 1 }));
    },

    clearQuote() {
      set({ quote: null });
    },

    setPanelOpen(open) {
      set(open ? { panelOpen: true, outcome: null } : { panelOpen: false });
    },

    setPinned(pinned) {
      set({ pinned });
      try { localStorage.setItem(PINNED_KEY, pinned ? '1' : '0'); } catch { /* 存不了就只管这一次 */ }
    },

    setDraft(draft) {
      set({ draft });
    },

    setView(view) {
      set({ view });
      if (view === 'history') void get().refreshSessions();
    },

    async send(raw, resend) {
      const typed = raw.trim();
      // 开头的技能词：消息里分开存（界面显示成蓝色技能词 + 后面的话），发给助手换成 /skill:<id>
      const { skill, text } = splitSkillText(typed);
      const wire = skill ? toWireText(typed) : typed;
      const fromDrafts = !resend;
      const { drafts, model } = get();
      if (fromDrafts && drafts.some(d => d.status !== 'done' || !modelCanRead(model, d.kind))) return;
      const attachments = resend?.attachments ?? drafts.map(d => d.att!).filter(Boolean);
      const quote = resend ? resend.quote : get().quote;
      let context = resend?.context ?? null;
      if (!typed && attachments.length === 0 && !quote) return;
      if (fromDrafts && skill?.id === UNIT_ASSESSMENT_SKILL && !get().busy) {
        // 「/单元测评」在单元页、作答页上：绑定到这个单元，结果直接写进进度（不在这段对话里就另开一段）
        const target = await findAssessmentTarget(text);
        if (target) {
          context = target.context;
          const fresh = !get().sessionPath;
          if (fresh || !sameBinding(sessionBind, target.binding)) {
            if (!fresh || get().blocks.length) await get().newChat();
            nextBind = target.binding;
          }
        }
      }
      const { busy, title } = get();
      const images = attachments.filter(a => a.kind === 'image').map(a => localFileUrl(a.path));
      const files = attachments.filter(a => a.kind !== 'image');
      set(s => ({
        blocks: [...s.blocks.filter(b => b.kind !== 'needKey'), {
          kind: 'user', text, ...(skill ? { skill: skill.id } : {}), ...(images.length ? { images } : {}), ...(files.length ? { files } : {}), ...(quote ? { quote } : {}),
          ...(context ? { context: { label: context.label } } : {}),
        }],
        title: title ?? (text || (skill ? skillText(skill).title : '') || quote?.text || attachments[0]?.name || null),
        busy: true,
        outcome: null,
        pendingText: null,
        pendingAttachments: [],
        pendingQuote: null,
        pendingContext: null,
        ...(fromDrafts ? { drafts: [], rejects: [], quote: null } : {}),
      }));
      if (busy) {
        // 生成中再发：核心按「做完这步再插进来」处理
        await sendToAgent(wire, attachments, quote, context).catch(() => {});
        return;
      }
      try {
        await ensureSession();
        await sendToAgent(wire, attachments, quote, context);
      } catch (e) {
        if (e instanceof AgentMissingKeyError) {
          set(s => ({ busy: false, pendingText: typed, pendingAttachments: attachments, pendingQuote: quote, pendingContext: context, blocks: [...s.blocks, { kind: 'needKey', invalid: false }], outcome: s.panelOpen ? null : { kind: 'needKey' } }));
        } else {
          const message = e instanceof Error ? e.message : String(e);
          set(s => ({ busy: false, blocks: [...s.blocks, { kind: 'error', errorKind: 'other', message }], outcome: s.panelOpen ? null : { kind: 'error' } }));
        }
      }
    },

    async startChat({ text, context, bind }) {
      if (get().busy) throw new AgentBusyError();
      await get().newChat();
      nextBind = bind ?? null;
      set(s => ({ panelOpen: true, outcome: null, view: 'chat', focusSeq: s.focusSeq + 1 }));
      await get().send(text, { attachments: [], quote: null, context: context ?? null });
      return get().sessionPath;
    },

    async stop() {
      await stopAgent().catch(() => {});
    },

    async undoCheckpoint(id, force) {
      const block = get().blocks.find((b): b is Extract<AgentBlock, { kind: 'checkpoint' }> => b.kind === 'checkpoint' && b.id === id);
      if (!block || block.state === 'working') return;
      // 撤完了再点（不带 force）= 撤销那次撤销，助手的改动回来
      const redo = block.state === 'undone' && !force;
      const target = redo ? block.undoId : block.id;
      if (!target) return;
      const patch = (next: Partial<Extract<AgentBlock, { kind: 'checkpoint' }>>) =>
        set(s => ({ blocks: s.blocks.map(b => (b.kind === 'checkpoint' && b.id === id ? { ...b, ...next } : b)) }));
      patch({ state: 'working', failed: false });
      try {
        const { getApi } = await import('@/services/api');
        const out = await getApi().call('checkpoints.undo', { id: target, ...(force ? { force } : {}) });
        const conflicts = out.conflicts.map(c => c.rel);
        // 告诉助手文件回退 / 恢复了：不然接着聊它以为页面还是它改完的样子（只记进会话，不触发回答）
        if (out.restored.length > 0 || conflicts.length > 0) {
          void noteToAgent({ kind: 'undo', redo, restored: out.restored, conflicts }).catch(() => {});
        }
        if (redo) {
          // 重做本身也是检查点：之后「撤销这一轮」撤的就是它
          patch(out.undoId ? { id: out.undoId, state: 'ready', undoId: null, conflicts } : { state: 'undone', conflicts });
        } else {
          patch({ state: out.undoId ? 'undone' : block.state, undoId: out.undoId ?? block.undoId ?? null, conflicts });
        }
      } catch {
        patch({ state: block.state, failed: true });
      }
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
      nextBind = null;
      sessionBind = null;
      if (get().busy) await get().stop();
      await closeAgent().catch(() => {});
      dropDeltas();
      set({ blocks: [], busy: false, outcome: null, sessionPath: null, sessionReady: false, title: null, pendingText: null, view: 'chat' });
    },

    async refreshSessions() {
      const sessions = await listAgentSessions().catch(() => [] as AgentSessionInfo[]);
      set({ sessions });
    },

    async openSession(path) {
      nextBind = null;
      sessionBind = null;
      if (get().busy) await get().stop();
      try {
        const started = await startAgent({ open: path, model: get().model });
        const info = get().sessions.find(s => s.path === path);
        dropDeltas();
        set({
          blocks: historyToBlocks(started.history),
          sessionPath: started.sessionPath,
          sessionReady: true,
          title: info?.title ?? null,
          busy: false,
          outcome: null,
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
        dropDeltas();
        set({ blocks: [], sessionPath: null, sessionReady: false, title: null, busy: false });
      }
      await get().refreshSessions();
    },

    async retryAfterKey() {
      const { pendingText, pendingAttachments, pendingQuote, pendingContext, sessionPath } = get();
      // key 是开会话时读的：强制重开
      set({ sessionReady: false, sessionPath });
      set(s => ({ blocks: s.blocks.filter(b => b.kind !== 'needKey') }));
      if (pendingText !== null) {
        // send 会再加一条用户消息：把原来那条先去掉
        set(s => {
          const sent = splitSkillText(pendingText);
          const idx = s.blocks.map(b => b.kind === 'user' && b.text === sent.text && (b.skill ?? null) === (sent.skill?.id ?? null)).lastIndexOf(true);
          return { blocks: idx >= 0 ? s.blocks.filter((_, i) => i !== idx) : s.blocks };
        });
        await get().send(pendingText, { attachments: pendingAttachments, quote: pendingQuote, context: pendingContext });
      } else {
        await ensureSession().catch(() => {});
      }
    },

    addAttachments(sources) {
      const { model, drafts } = get();
      const rejects: AttachReject[] = [];
      const added: DraftAttachment[] = [];
      const srcOf = new Map<string, AttachmentSource>();
      for (const src of sources) {
        const kind = attachmentKind(src.name, 'mime' in src ? src.mime : undefined);
        if (!modelCanRead(model, kind)) {
          rejects.push({ name: src.name, kind, reason: unreadableReason(kind, AGENT_MODEL_LABELS[model]) });
          continue;
        }
        if ('bytes' in src) {
          const limit = kind === 'image' ? AGENT_IMAGE_MAX_BYTES : AGENT_FILE_MAX_BYTES;
          if (src.bytes.byteLength > limit) {
            rejects.push({ name: src.name, kind, reason: ta('attach.tooBig', { mb: Math.round(limit / 1024 / 1024) }) });
            continue;
          }
        }
        if (drafts.length + added.length >= AGENT_MAX_ATTACHMENTS) {
          rejects.push({ name: src.name, kind, reason: ta('attach.tooMany', { n: AGENT_MAX_ATTACHMENTS }) });
          continue;
        }
        const key = `d${++draftSeq}`;
        srcOf.set(key, src);
        added.push({ key, name: src.name, kind, status: 'uploading' });
      }
      set(s => ({ drafts: [...s.drafts, ...added], rejects }));

      const patch = (key: string, next: Partial<DraftAttachment>) =>
        set(s => ({ drafts: s.drafts.map(d => (d.key === key ? { ...d, ...next } : d)) }));
      const drop = (key: string, name: string, kind: AgentAttachmentKind, reason: string) =>
        set(s => ({ drafts: s.drafts.filter(d => d.key !== key), rejects: [...s.rejects, { name, kind, reason }] }));
      const stillThere = (key: string) => get().drafts.some(d => d.key === key);

      added.forEach(draft => {
        const src = srcOf.get(draft.key)!;
        void (async () => {
          let att: AgentAttachment;
          try {
            att = await storeAttachment(src);
          } catch (e) {
            if (stillThere(draft.key)) drop(draft.key, draft.name, draft.kind, e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
            return;
          }
          // 存的时候用户已经点了 ×
          if (!stillThere(draft.key)) { void removeAttachment(att.id).catch(() => {}); return; }
          const preview = att.kind === 'image' ? localFileUrl(att.path) : undefined;
          if (att.kind !== 'pdf' && att.kind !== 'epub') {
            patch(draft.key, { att, preview, status: 'done' });
            return;
          }
          patch(draft.key, { att, status: 'processing' });
          const textPath = await convertAttachmentText(att).catch(() => null);
          if (!stillThere(draft.key)) return;
          if (!textPath) {
            drop(draft.key, draft.name, draft.kind, ta('attach.noText'));
            void removeAttachment(att.id).catch(() => {});
            return;
          }
          patch(draft.key, { att: { ...att, textPath }, status: 'done' });
        })();
      });
    },

    removeDraft(key) {
      const draft = get().drafts.find(d => d.key === key);
      set(s => ({ drafts: s.drafts.filter(d => d.key !== key) }));
      if (draft?.att) void removeAttachment(draft.att.id).catch(() => {});
    },

    clearRejects() {
      set({ rejects: [] });
    },

    setPreview(preview) {
      set({ preview });
    },
  };
});
