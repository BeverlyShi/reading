/**
 * host.ts — 桌面 app 里的助手子进程：收主进程的请求（开会话、发话、停止、回答…），把界面事件推回去。
 *
 * 一个子进程只开一个聊天会话：换会话就把旧的关掉再开新的（Pi 一进程只加载一次，配置目录全程不变）。
 * 后台任务（模块请助手做事）另开只读会话，单独排队（见 taskRunner.ts），关掉、切换聊天不影响它们。
 * 写工具照旧经本机 17872 交给 app 执行，和命令行、Claude 桌面版走同一条路；write / edit 改 wiki 页面经服务端口走 pages.write。
 * 消息约定见 @reading/core/agent。
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { isAgentTaskSkill, splitAttachmentBlock, splitContextBlock, splitQuoteBlock, splitSkillBlock } from '@reading/core/agent';
import { isProviderId } from '@reading/core/gateway';
import { setHandedKeys } from '@reading/core/keychain';
import { setToolServiceClient } from './toolService.js';
import { createPortApiClient, fromEmitterPort, type EmitterPortLike, type PortApiClient } from '@reading/core/service/client';
import type {
  AgentAttachment,
  AgentHistoryItem,
  AgentHostMessage,
  AgentHostRequest,
  AgentStarted,
  AgentStartOptions,
  PageChange,
} from '@reading/core/agent';

import { createWenjiAgent, DEFAULT_SKILLS_DIR, type WenjiAgent } from './agent.js';
import { MissingApiKeyError, setAgentModelSource } from './models.js';
import { taskSessionsDir } from './paths.js';
import { createRoundTracer, type RoundTracer } from './phoenixTrace.js';
import { deleteSession, listSessions, renameSession } from './sessions.js';
import { createTaskRunner } from './taskRunner.js';
import { setWikiWriteClient } from './tools/wikiWriter.js';

export interface HostPort {
  post(message: AgentHostMessage): void;
  onMessage(listener: (message: { reqId: number; request: AgentHostRequest }) => void): void;
  /**
   * 主进程发来的知识库服务端口（父进程消息 { type: 'service-port' } + ports[0]；服务重启后会再发）。
   * 有了它，模型配置与 Key 向服务取、每轮用量报给服务；没有（老入口、测试）就本进程直接查网关。
   */
  onServicePort?(listener: (port: EmitterPortLike) => void): void;
}

/** 接上知识库服务：模型配置与 Key 从服务取（models.agentModel），用量报回服务（models.recordUsage） */
export function connectModelService(port: HostPort): PortApiClient | null {
  if (!port.onServicePort) return null;
  const client = createPortApiClient({ origin: 'agent' });
  port.onServicePort(p => client.attach(fromEmitterPort(p)));
  // 主题工具也经这条连接交给服务执行（任务 14b）
  setToolServiceClient(client);
  // write / edit 改 wiki 页面也经这条连接交给服务（pages.write，记成 AI 编辑；见 tools/wikiWriter.ts）
  setWikiWriteClient(client);
  setAgentModelSource({
    async resolve(id) {
      const r = await client.call('models.agentModel', { model: id });
      if (!isProviderId(r.provider)) throw new Error(`服务给了不认识的服务商：${r.provider}`);
      return { provider: r.provider, model: r.model, label: r.label, ...(r.apiKey ? { apiKey: r.apiKey } : {}) };
    },
    recordUsage(record) {
      const { costUsd, error, ...rest } = record;
      void client
        .call('models.recordUsage', {
          record: {
            ...rest,
            promptTokens: Math.max(0, Math.round(rest.promptTokens)),
            completionTokens: Math.max(0, Math.round(rest.completionTokens)),
            totalTokens: Math.max(0, Math.round(rest.totalTokens)),
            ...(costUsd !== undefined && costUsd >= 0 ? { costUsd } : {}),
            ...(error ? { error } : {}),
          },
        })
        .catch(e => console.warn('[agent] 用量报给服务失败', e));
    },
  });
  return client;
}

interface ContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  thinking?: string;
  id?: string;
  name?: string;
  arguments?: Record<string, unknown>;
}

function textParts(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as ContentPart[]).filter(p => p.type === 'text').map(p => p.text ?? '').join('');
}

/**
 * 后台任务点名的技能：读 <技能目录>/<名字>/SKILL.md，去掉 frontmatter。只认白名单（AGENT_TASK_SKILLS），读不到为 null
 */
export async function loadTaskSkill(name: string, skillsDir = DEFAULT_SKILLS_DIR): Promise<{ name: string; body: string; dir: string } | null> {
  if (!isAgentTaskSkill(name)) return null;
  const dir = join(skillsDir, name);
  const text = await readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => null);
  if (!text) return null;
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
  return body ? { name, body, dir } : null;
}

/** 会话里的消息 → 界面回放用的记录（较早内容整理过的只剩一条分隔线） */
export function historyOf(messages: AgentSession['messages']): AgentHistoryItem[] {
  const items: AgentHistoryItem[] = [];
  const tools = new Map<string, Extract<AgentHistoryItem, { kind: 'tool' }>>();
  for (const raw of messages as unknown as Array<Record<string, unknown>>) {
    const role = raw.role;
    if (role === 'user') {
      // 点名技能的一句：Pi 存的是展开后的技能全文，回放只显示技能词 + 用户的话。
      // 先拆技能段（锚定开头），免得技能正文里出现的 <quote> / <attachments> 被误拆
      const { skill, text: afterSkill } = splitSkillBlock(textParts(raw.content).trim());
      const split = splitAttachmentBlock(afterSkill);
      const { attachments } = split;
      const { text: afterQuote, quote } = splitQuoteBlock(split.text);
      const { text, context } = splitContextBlock(afterQuote);
      const images = Array.isArray(raw.content)
        ? (raw.content as ContentPart[]).filter(p => p.type === 'image' && p.data).map(p => `data:${p.mimeType ?? 'image/png'};base64,${p.data}`)
        : [];
      const files = attachments.filter((a): a is AgentAttachment => a.kind !== 'image' && typeof a.path === 'string');
      if (text || skill || images.length || files.length || quote || context) {
        items.push({ kind: 'user', text, ...(skill ? { skill } : {}), ...(images.length ? { images } : {}), ...(files.length ? { files } : {}), ...(quote ? { quote } : {}), ...(context ? { context } : {}) });
      }
    } else if (role === 'assistant') {
      const parts = (raw.content ?? []) as ContentPart[];
      const text = parts.filter(p => p.type === 'text').map(p => p.text ?? '').join('').trim();
      const thinking = parts.filter(p => p.type === 'thinking').map(p => p.thinking ?? '').join('').trim();
      if (text || thinking) items.push({ kind: 'assistant', text, ...(thinking ? { thinking } : {}) });
      for (const p of parts) {
        if (p.type !== 'toolCall' || !p.id) continue;
        const item = { kind: 'tool' as const, id: p.id, tool: p.name ?? '', args: p.arguments ?? {}, ok: true };
        tools.set(p.id, item);
        items.push(item);
      }
    } else if (role === 'toolResult') {
      const item = tools.get(String(raw.toolCallId));
      if (item && raw.isError) {
        item.ok = false;
        item.error = textParts(raw.content);
      }
      const changes = ((raw.details as { pageChanges?: PageChange[] } | undefined)?.pageChanges ?? [])
        .filter(c => c.action !== 'delete');
      for (const change of changes) items.push({ kind: 'page', change });
    } else if (role === 'compactionSummary') {
      items.push({ kind: 'compaction' });
    }
  }
  return items;
}

export function runHost(port: HostPort): void {
  // 非模型的 Key 只用主进程交来的（每次开会话交一份），本进程不读钥匙串：读了会在 app 之外再弹一次授权框。
  // 模型的服务商、模型与 Key 向知识库服务取
  setHandedKeys({});
  connectModelService(port);
  let agent: WenjiAgent | null = null;
  let unsubscribe: (() => void) | null = null;
  let tracer: RoundTracer | null = null;
  /** 开发版给了地址才推（WENJI_PHOENIX_URL，见 desktop/agentHost.ts） */
  const phoenixUrl = process.env.WENJI_PHOENIX_URL?.trim();

  const close = () => {
    unsubscribe?.();
    unsubscribe = null;
    tracer?.dispose();
    tracer = null;
    agent?.dispose();
    agent = null;
  };

  const start = async (options: AgentStartOptions): Promise<AgentStarted> => {
    close();
    setHandedKeys(options.keys ?? {});
    // 结果去处：新对话按 bind 绑定；打开老会话按会话文件里记的恢复（没记就没有 submit_result）
    let sessionPath: string | null = null;
    const next = await createWenjiAgent({
      session: options.session,
      model: options.model,
      apiKey: options.apiKey,
      allowBash: options.allowBash,
      result: {
        ...(options.session === 'new' && options.bind ? { binding: options.bind } : {}),
        submit: (value, binding) => port.post({ type: 'event', event: { type: 'result', binding, value, session: sessionPath } }),
      },
    });
    sessionPath = next.session.sessionFile ?? null;
    agent = next;
    unsubscribe = next.subscribe(event => port.post({ type: 'event', event }));
    if (phoenixUrl) {
      tracer = await createRoundTracer(next.session, { url: phoenixUrl, model: () => next.model }).catch(() => null);
    }
    return { sessionPath: next.session.sessionFile ?? null, model: next.model, history: historyOf(next.session.messages) };
  };

  // 后台任务：每个任务一个只读会话（不能写、不能问人、不附位置行），会话文件放 sessions/tasks。
  // 结果用 submit_result 交回；没给去处的按任意 JSON
  const tasks = createTaskRunner({
    loadSkill: name => loadTaskSkill(name),
    create: (options, submit) => createWenjiAgent({
      mode: 'background',
      readOnly: true,
      interactive: false,
      userContext: false,
      session: 'new',
      sessionDir: taskSessionsDir(),
      model: options.model,
      apiKey: options.apiKey,
      ...(options.lang ? { lang: options.lang } : {}),
      result: {
        binding: options.bind ?? { topic: options.topic ?? '', data: '', key: '', kind: 'json' },
        submit,
      },
    }),
  });

  const need = (): WenjiAgent => {
    if (!agent) throw new Error('助手还没开始');
    return agent;
  };

  const handle = async (request: AgentHostRequest): Promise<unknown> => {
    switch (request.op) {
      case 'start':
        return start(request.options);
      case 'send': {
        const current = need();
        tracer?.begin(request.text);
        // 一轮跑完才 resolve：不等它，结果都走事件
        current.send(request.text, request.attachments ?? [], request.quote, request.context).catch((e: unknown) => {
          port.post({ type: 'event', event: { type: 'error', kind: 'other', message: (e as Error).message ?? String(e) } });
          port.post({ type: 'event', event: { type: 'done', aborted: true, tokens: 0, cost: 0 } });
        });
        return null;
      }
      case 'stop':
        await agent?.stop();
        return null;
      case 'answer':
        agent?.answer(request.id, request.value);
        return null;
      case 'setModel':
        await need().setModel(request.model);
        return null;
      case 'note':
        // 对话已经关了就不记（撤销照样生效，只是没有会话可写）
        await agent?.note(request.note);
        return null;
      case 'close':
        close();
        return null;
      case 'list': {
        const lang = agent?.lang ?? 'zh';
        const list = await listSessions(undefined, lang);
        return list.filter(s => s.messageCount > 0).map(s => ({ path: s.path, title: s.title, modified: s.modified.getTime() }));
      }
      case 'rename':
        await renameSession(request.path, request.name);
        return null;
      case 'delete':
        if (agent && agent.session.sessionFile === request.path) close();
        await deleteSession(request.path);
        return null;
      case 'task': {
        // 只更新 Key，不碰聊天的会话（Key 与开聊天时交的是同一份）
        const { keys, ...options } = request.options;
        if (keys && Object.keys(keys).length > 0) setHandedKeys(keys);
        return tasks.run(options);
      }
      case 'cancelTask':
        return tasks.cancel(request.id);
    }
  };

  port.onMessage(({ reqId, request }) => {
    handle(request).then(
      result => port.post({ type: 'reply', reqId, ok: true, result }),
      (e: unknown) => port.post({
        type: 'reply',
        reqId,
        ok: false,
        error: (e as Error)?.message ?? String(e),
        ...(e instanceof MissingApiKeyError ? { code: 'missing_key' } : {}),
      }),
    );
  });
  port.post({ type: 'ready' });
}
