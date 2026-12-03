/**
 * moduleChatAction — 模块打开助手对话（学习计划改版批 2）。
 *
 * assistant.chat `{ skill?, text, context?, bind? }`：
 *   · 新开一段对话、打开助手面板，发出 `/<技能词> <text>`（skill 只认 SLASH_SKILLS 里的 id）；
 *   · context = `{ label, data }`：data（≤ 64 KB 的 JSON）跟着这句发给助手，气泡上只显示一行「附带：<label>」；
 *   · bind = `{ data, key, kind }`：这段对话的结果去处（本主题的共享数据 data 的 key，格式 kind，见
 *     @reading/core/assessment）。对话里助手用 submit_result 交回，app 校验后写进这个键（services/agent/boundResults）。
 *     开对话前先把这个键写成 `{ status: 'running', startedAt }`，开好后补上 `session`（会话文件）；
 *   · 助手正在回答时直接拒绝（「助手正在忙」），不排队。返回 `{ session }`。
 * assistant.open `{ session }`：打开助手面板、回到那段对话（「和助手讨论」用），只认会话列表里有的。
 */
import i18n from '@/i18n';
import { AGENT_CONTEXT_LABEL_MAX, AGENT_CONTEXT_MAX_BYTES, type AgentContext } from '@reading/core/agent';
import { isResultKind, type ResultBinding } from '@reading/core/assessment';
import { isModuleJsonObject, MODULE_ID_RE } from '@reading/core/wikiModuleSpec';
import { slashSkillById, typedSkillText } from '@/services/agent/slashSkills';
import { ModuleCallError } from './moduleCallError';
import type { ModuleAction, ModuleActionParams } from './moduleActions';
import { updateTopicData } from './topicData';

/** 发出的那句最多这么多字 */
export const ASSISTANT_CHAT_TEXT_MAX = 2000;
const KEY_MAX = 100;
const DESCRIBE_MAX = 60;

type ErrorKey = 'badChatText' | 'badSkill' | 'badContext' | 'badBind' | 'notInTopic' | 'assistantBusy' | 'badSession';

const fail = (key: ErrorKey, options: Record<string, unknown> = {}): never => {
  throw new ModuleCallError(i18n.t(`editor:module.call.${key}`, options));
};

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

interface ChatParams {
  text: string;
  skill: string | null;
  context: AgentContext | null;
  bind: Omit<ResultBinding, 'topic'> | null;
}

function parseContext(value: unknown): AgentContext | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return fail('badContext');
  const label = typeof value.label === 'string' ? value.label.trim() : '';
  if (!label || label.length > AGENT_CONTEXT_LABEL_MAX) return fail('badContext');
  // 借对象的校验（纯 JSON、不超上限）：包一层，多出来的 `{"v":}` 记进上限
  if (value.data === undefined || !isModuleJsonObject({ v: value.data }, AGENT_CONTEXT_MAX_BYTES + 6)) return fail('badContext');
  return { label, data: value.data };
}

function parseBind(value: unknown): Omit<ResultBinding, 'topic'> | null {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return fail('badBind');
  const { data, key, kind } = value;
  if (typeof data !== 'string' || !MODULE_ID_RE.test(data)
    || typeof key !== 'string' || !key.trim() || key.length > KEY_MAX || key === '__proto__'
    || !isResultKind(kind)) {
    return fail('badBind');
  }
  return { data, key, kind };
}

function parseParams(params: ModuleActionParams): ChatParams {
  const text = typeof params.text === 'string' ? params.text.trim() : '';
  if (!text || text.length > ASSISTANT_CHAT_TEXT_MAX) fail('badChatText', { max: ASSISTANT_CHAT_TEXT_MAX });
  let skill: string | null = null;
  if (params.skill !== undefined && params.skill !== null) {
    if (typeof params.skill !== 'string' || !slashSkillById(params.skill)) fail('badSkill');
    skill = params.skill as string;
  }
  return { text, skill, context: parseContext(params.context), bind: parseBind(params.bind) };
}

const short = (text: string) => {
  const flat = text.replace(/\s+/g, ' ');
  return flat.length > DESCRIBE_MAX ? `${flat.slice(0, DESCRIBE_MAX)}…` : flat;
};

export const assistantChatAction: ModuleAction = {
  name: 'assistant.chat',
  permission: 'assistant',
  writes: true,
  describe: params => i18n.t('editor:module.action.assistantChat', { text: short(typeof params.text === 'string' ? params.text.trim() : '') }),
  run: async (ctx, params) => {
    const { text, skill, context, bind } = parseParams(params);
    if (bind && (!ctx.root || !ctx.topic)) return fail('notInTopic');
    const { useAgentStore, AgentBusyError } = await import('@/stores/agentStore');
    const store = useAgentStore.getState();
    if (store.busy) return fail('assistantBusy');

    const binding: ResultBinding | null = bind && ctx.topic ? { topic: ctx.topic, ...bind } : null;
    const root = ctx.root;
    if (binding && root) {
      await updateTopicData(root, binding.topic, binding.data, current => ({
        ...(current ?? {}),
        [binding.key]: { status: 'running', startedAt: Date.now() },
      }));
    }

    let session: string | null;
    try {
      session = await store.startChat({ text: skill ? typedSkillText(skill, text) : text, context, bind: binding });
    } catch (e) {
      if (e instanceof AgentBusyError) return fail('assistantBusy');
      throw e;
    }
    if (binding && root && session) {
      // 结果可能已经先交回来了：只补 session，不动别的字段
      await updateTopicData(root, binding.topic, binding.data, current => {
        const base = current ?? {};
        const slot = isObject(base[binding.key]) ? base[binding.key] as Record<string, unknown> : {};
        return { ...base, [binding.key]: { ...slot, session } };
      });
    }
    return { session };
  },
};

export const assistantOpenAction: ModuleAction = {
  name: 'assistant.open',
  permission: 'assistant',
  writes: false,
  describe: () => i18n.t('editor:module.action.assistantOpen'),
  run: async (_ctx, params) => {
    const session = typeof params.session === 'string' ? params.session : '';
    if (!session) return fail('badSession');
    const { useAgentStore } = await import('@/stores/agentStore');
    const store = useAgentStore.getState();
    if (store.sessionPath !== session) {
      await store.refreshSessions();
      if (!useAgentStore.getState().sessions.some(s => s.path === session)) return fail('badSession');
      if (useAgentStore.getState().busy) return fail('assistantBusy');
      await store.openSession(session);
    }
    useAgentStore.getState().setPanelOpen(true);
    return null;
  },
};
