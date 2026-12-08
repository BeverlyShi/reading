/**
 * agentHost.ts — 内置助手的主进程这一端：按需起助手子进程（packages/agent 的 host），把界面的请求转过去、
 * 把助手事件转给界面（事件名 agent-event）。
 *
 * 助手跑在独立的 utilityProcess 里：模型请求、读文件、上下文整理都重，放主进程会卡界面；崩了也只丢当前回复。
 * 模型的服务商、模型与 Key 由助手经端口向知识库服务取（模型网关在服务里，见 serviceHost.subscribeServicePort）；
 * 其余 Key（硅基流动）仍由主进程读钥匙串交给子进程（钥匙串授权框只弹在 app 本体上）。
 */

import path from 'node:path';
import { app, utilityProcess, type UtilityProcess } from 'electron';
import { isAgentTaskSkill } from '@reading/core/agent';
import type { AgentAttachment, AgentContext, AgentHostMessage, AgentHostRequest, AgentModelId, AgentNote, AgentQuote } from '@reading/core/agent';
import { isResultBinding } from '@reading/core/assessment';
import { getApiKey } from '@reading/core/keychain';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { emit } from './ipc';
import { localEndpoint } from './localServer';
import { subscribeServicePort } from './serviceHost';

/**
 * 打包后：和 main.cjs 同在 dist/ 的 agent-host.mjs（scripts/build.mjs 打的）；
 * 开发时：dist/main.cjs → packages/agent/bin，经 tsx 直接跑源码
 */
const HOST_ENTRY = app.isPackaged
  ? path.join(__dirname, 'agent-host.mjs')
  : path.resolve(__dirname, '../../agent/bin/wenji-agent-host.js');

/**
 * 打包后随包的资源：助手配置目录（提示词、设置、skill）交给子进程（WENJI_PI_DIR），bin/（rg）放到子进程 PATH 最前面，
 * 助手的 grep 工具和 Pi 都从 PATH 找 rg。Windows 上环境变量名可能是 Path，沿用原来的键名
 */
function packagedEnv(): Record<string, string> {
  if (!app.isPackaged) return {};
  const pathKey = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH';
  const bin = path.join(process.resourcesPath, 'bin');
  return {
    WENJI_PI_DIR: path.join(process.resourcesPath, 'pi-config'),
    [pathKey]: [bin, process.env[pathKey]].filter(Boolean).join(path.delimiter),
  };
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

class AgentError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

let child: UtilityProcess | null = null;
let ready: Promise<void> | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function spawn(): Promise<void> {
  if (ready) return ready;
  ready = new Promise<void>((resolve, reject) => {
    const port = localEndpoint()?.port;
    const proc = utilityProcess.fork(HOST_ENTRY, [], {
      serviceName: 'wenji-agent',
      stdio: 'pipe',
      env: {
        ...process.env,
        ...packagedEnv(),
        ...(port ? { WENJI_APP_PORT: String(port) } : {}),
        // 开发版每轮推一条 trace 到本机 Phoenix（没开就跳过）；正式版不推
        ...(!app.isPackaged && !process.env.WENJI_PHOENIX_URL ? { WENJI_PHOENIX_URL: 'http://127.0.0.1:6006' } : {}),
      },
    });
    child = proc;
    // 连知识库服务：模型配置与 Key 从那儿取、用量报回去；服务重启后会再发一个新端口
    const offServicePort = subscribeServicePort('agent', servicePort => proc.postMessage({ type: 'service-port' }, [servicePort]));
    proc.stdout?.on('data', d => process.stdout.write(`[agent] ${d}`));
    proc.stderr?.on('data', d => process.stderr.write(`[agent] ${d}`));
    proc.on('message', (msg: AgentHostMessage) => {
      if (msg.type === 'ready') return resolve();
      if (msg.type === 'event') return emit('agent-event', msg.event);
      const p = pending.get(msg.reqId);
      if (!p) return;
      pending.delete(msg.reqId);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new AgentError(msg.error, msg.code));
    });
    proc.on('exit', code => {
      offServicePort();
      const wasReady = child === proc;
      child = null;
      ready = null;
      const err = new AgentError(tr('助手进程意外退出，请重试', 'The assistant process exited unexpectedly. Please try again.'));
      for (const p of pending.values()) p.reject(err);
      pending.clear();
      reject(err);
      if (wasReady && code !== 0) {
        console.error(`[agent] host exited with code ${code}`);
        emit('agent-event', { type: 'error', kind: 'other', message: err.message });
        emit('agent-event', { type: 'done', aborted: true, tokens: 0, cost: 0 });
      }
    });
  });
  return ready;
}

async function request(req: AgentHostRequest): Promise<unknown> {
  await spawn();
  return new Promise((resolve, reject) => {
    const reqId = nextId++;
    pending.set(reqId, { resolve, reject });
    child!.postMessage({ reqId, request: req });
  });
}

/** 界面拿到的错误：缺 key 时消息前缀 missing_key:，界面据此出「填 key」卡 */
async function call(req: AgentHostRequest): Promise<unknown> {
  try {
    return await request(req);
  } catch (e) {
    if (e instanceof AgentError && e.code) throw new Error(`${e.code}:${e.message}`);
    throw e;
  }
}

/**
 * 子进程要用的非模型 Key：硅基流动（搜索资料的向量检索；改名前的旧条目兜底）。模型的 Key 助手向服务取。
 * 每次开会话现读，用户刚在设置里改过也能跟上
 */
function handedKeys(): Record<string, string> {
  const keys: Record<string, string> = {};
  const siliconflow = getApiKey('siliconflow') || getApiKey('siliconflow-proxy');
  if (siliconflow) keys.siliconflow = siliconflow;
  return keys;
}

registerCommand('agent_start', a => {
  const session = typeof a.open === 'string' && a.open ? { open: a.open } : 'new';
  const keys = handedKeys();
  return call({
    op: 'start',
    options: {
      session,
      model: a.model as AgentModelId,
      keys,
      allowBash: Boolean(a.allowBash),
      // 模块打开的对话：结果去处（只对新对话有效）
      ...(session === 'new' && isResultBinding(a.bind) ? { bind: a.bind } : {}),
    },
  });
});
registerCommand('agent_send', a => call({
  op: 'send',
  text: String(a.text ?? ''),
  attachments: Array.isArray(a.attachments) ? (a.attachments as AgentAttachment[]) : [],
  ...(a.quote && typeof a.quote === 'object' ? { quote: a.quote as AgentQuote } : {}),
  ...(a.context && typeof a.context === 'object' && typeof (a.context as AgentContext).label === 'string' ? { context: a.context as AgentContext } : {}),
}));
registerCommand('agent_stop', () => (child ? call({ op: 'stop' }) : null));
registerCommand('agent_answer', a => call({ op: 'answer', id: String(a.id), value: a.value ?? null }));
registerCommand('agent_set_model', a => call({ op: 'setModel', model: a.model as AgentModelId }));
registerCommand('agent_note', a => (child && a.note && typeof a.note === 'object' ? call({ op: 'note', note: a.note as AgentNote }) : null));
registerCommand('agent_close', () => (child ? call({ op: 'close' }) : null));
registerCommand('agent_list_sessions', () => call({ op: 'list' }));
registerCommand('agent_rename_session', a => call({ op: 'rename', path: String(a.path), name: String(a.name ?? '') }));
registerCommand('agent_delete_session', a => call({ op: 'delete', path: String(a.path) }));
// 后台任务（模块请助手做事）：跑完才回复 { ok, value | error }；和聊天各开各的会话，不会关掉正在聊的
registerCommand('agent_task', a => {
  const keys = handedKeys();
  return call({
    op: 'task',
    options: {
      id: String(a.id ?? ''),
      task: String(a.task ?? ''),
      input: a.input,
      topic: typeof a.topic === 'string' && a.topic ? a.topic : null,
      ...(typeof a.model === 'string' ? { model: a.model as AgentModelId } : {}),
      ...(a.lang === 'en' || a.lang === 'zh' ? { lang: a.lang as 'zh' | 'en' } : {}),
      keys,
      ...(isResultBinding(a.bind) ? { bind: a.bind } : {}),
      ...(isAgentTaskSkill(a.skill) ? { skill: a.skill } : {}),
    },
  });
});
registerCommand('agent_task_cancel', a => (child ? call({ op: 'cancelTask', id: String(a.id ?? '') }) : false));

export function shutdownAgent(): void {
  child?.kill();
  child = null;
  ready = null;
}
