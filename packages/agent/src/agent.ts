/**
 * agent.ts — 助手唯一的入口 createWenjiAgent：给 wiki 目录、数据目录、模型，回一个 Pi 会话。
 *
 * 命令行、评测台、将来 Electron 的助手子进程都调它，评测测到的就是用户用到的。
 *
 * Pi 的配置目录要在 Pi 模块加载**之前**用环境变量指定（rg/fd 目录、凭据与模型缓存路径都是加载时按
 * PI_CODING_AGENT_DIR 算好的，不看 SDK 的 agentDir 选项），所以 Pi 一律在 loadPi() 里动态加载。
 * 同一进程只加载一次：第一次调用定下的目录对整个进程生效（助手跑在自己的子进程里，正好一进程一个用户）。
 */

import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { AgentSession, ExtensionFactory, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { formatAttachmentBlock, formatQuoteBlock, type AgentAttachment, type AgentQuote } from '@reading/core/agent';
import type { DispatchPorts } from '@reading/mcp/dispatch';

import { askUserTool, type AskAnswer, type AskQuestion } from './askUser.js';
import { translateEvent, type WenjiEvent } from './events.js';
import { createFsTools, hasRipgrep } from './fsTools.js';
import { guardExtension, isInside, type SessionMode } from './guard.js';
import { DEFAULT_MODEL, MissingApiKeyError, MODEL_IDS, PROVIDER, readDeepseekKey, type WenjiModelId } from './models.js';
import { attachmentsDir, piAgentDir, sessionsDir } from './paths.js';
import { systemPrompt, type Lang } from './prompt.js';
import { createWenjiTools, type ToolOverride } from './tools.js';
import { appContextSource, userContextExtension, type UserContextSource } from './userContext.js';

type PiModule = typeof import('@earendil-works/pi-coding-agent');

/**
 * 插件里的两本 skill（速递、交互模块）。打包后的 app 由主进程用 WENJI_SKILLS_DIR 指到随包的 resources/skills；
 * 没设时按源码位置找（本文件在 packages/agent/src/）
 */
export const DEFAULT_SKILLS_DIR = process.env.WENJI_SKILLS_DIR?.trim()
  || resolve(dirname(fileURLToPath(import.meta.url)), '../../../plugin/skills');

/** 上下文到这么多 token 就自动整理（两个模型窗口都是 100 万，太长又慢又贵，回答也会变差） */
export const COMPACT_AT_TOKENS = 100_000;
/** 整理时保留最近这么多 token 的原文 */
export const KEEP_RECENT_TOKENS = 20_000;

export type ThinkingLevel = 'off' | 'low' | 'high' | 'max';

export type SessionChoice =
  | 'new'
  /** 接着最近一次会话 */
  | 'continue'
  /** 不落盘（评测、一次性问答） */
  | 'memory'
  | { open: string };

export interface WenjiAgentOptions {
  /** app 数据目录；默认按平台推（与 Tauri 版同一个目录） */
  dataDir?: string;
  /** wiki 根目录；默认读 app 设置里的 wiki_root */
  wikiRoot?: string;
  /** 界面语言；默认读 app 设置 */
  lang?: Lang;
  model?: WenjiModelId;
  thinkingLevel?: ThinkingLevel;
  /** 默认环境变量 DEEPSEEK_API_KEY → 钥匙串 */
  apiKey?: string;
  /** 默认 chat；background 只能新建（见 guard.ts） */
  mode?: SessionMode;
  /** 默认 new */
  session?: SessionChoice;
  /** 工具分发的依赖；默认直开用户的库（不跑迁移）+ 转发给在跑的 app */
  ports?: DispatchPorts;
  skillsDir?: string;
  /** 设置里的「执行命令」开关，默认关；只在对话里生效，每条都要用户点允许 */
  allowBash?: boolean;
  /** 有没有人能回答确认和提问；默认对话 = 有、后台 = 没有（没有时不给 ask_user，命令一律不允许） */
  interactive?: boolean;
  /** 每轮附一行「用户在哪」的来源；默认问在跑的 app，false = 不附（评测要可复现） */
  userContext?: UserContextSource | false;
  /** 换掉某次工具调用的执行（评测台的 dry 模式用） */
  overrideTool?: ToolOverride;
}

export interface WenjiAgent {
  session: AgentSession;
  wikiRoot: string;
  lang: Lang;
  model: WenjiModelId;
  /** 实际开着的工具名（grep 要看本机有没有 rg） */
  tools: string[];
  /** 界面事件（见 events.ts）；返回取消订阅 */
  subscribe(listener: (event: WenjiEvent) => void): () => void;
  /**
   * 发一句话。空闲时开始新的一轮，跑完才 resolve；生成中再发，按「做完当前这步再插进来」处理。
   * 附件：图片直接给模型看，其他的在这句话末尾附一段说明（路径），助手自己用 read 读。
   */
  /** quote：「AI 伴读」带过来的那段原文与出处 */
  send(text: string, attachments?: AgentAttachment[], quote?: AgentQuote): Promise<void>;
  /** 停止：没回答的确认当作拒绝、提问当作跳过，然后中止 */
  stop(): Promise<void>;
  /** 回答确认（true / false）或提问（每题一个答案，null = 跳过） */
  answer(id: string, value: boolean | AskAnswer[] | null): void;
  setModel(id: WenjiModelId): Promise<void>;
  dispose(): void;
}

let piPromise: Promise<PiModule> | null = null;

/** 把 Pi 关在 app 自己的目录里，并且不联网（模型请求除外），然后才加载 Pi */
export function loadPi(dataDir?: string): Promise<PiModule> {
  if (!piPromise) {
    process.env.PI_CODING_AGENT_DIR = piAgentDir(dataDir);
    process.env.PI_OFFLINE = '1';
    process.env.PI_TELEMETRY = '0';
    process.env.PI_SKIP_VERSION_CHECK = '1';
    piPromise = import('@earendil-works/pi-coding-agent');
  }
  return piPromise;
}

function realOr(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

interface DefaultPorts {
  ports: DispatchPorts;
  close(): void;
  wikiRoot(): Promise<string | null>;
}

/** 默认分发依赖：直开用户的库（不跑迁移，迁移只归 app）+ 读的 app 开着问 app、写的交给 app */
async function openDefaultPorts(dataDir?: string): Promise<DefaultPorts> {
  const { openAppDb } = await import('@reading/core/db/node');
  const { createNodeToolDeps, readWikiRootFromDb } = await import('@reading/core/node');
  const { callApp, isAppRunning } = await import('@reading/mcp/appBridge');
  const db = await openAppDb(dataDir, { migrate: false });
  return {
    ports: { deps: createNodeToolDeps(db), isAppRunning, callApp },
    close: () => db.close(),
    wikiRoot: () => readWikiRootFromDb(db),
  };
}

export async function createWenjiAgent(opts: WenjiAgentOptions = {}): Promise<WenjiAgent> {
  const pi = await loadPi(opts.dataDir);
  const { InMemoryCredentialStore } = await import('@earendil-works/pi-ai');

  const owned = opts.ports ? null : await openDefaultPorts(opts.dataDir);
  const ports = opts.ports ?? owned!.ports;
  try {
    const wikiRootRaw = opts.wikiRoot ?? (await owned?.wikiRoot());
    if (!wikiRootRaw) throw new Error('还没有设置 wiki 目录：请先在 app 里选好 wiki 文件夹。');
    const wikiRoot = realOr(wikiRootRaw);
    const lang: Lang = opts.lang ?? ((await ports.deps.uiLanguage()) === 'en' ? 'en' : 'zh');

    const apiKey = opts.apiKey ?? (await readDeepseekKey());
    if (!apiKey) throw new MissingApiKeyError();

    // 模型与 Key：凭据只放内存，模型目录不联网刷新
    const runtime = await pi.ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    await runtime.setRuntimeApiKey(PROVIDER, apiKey);
    const modelId = opts.model ?? DEFAULT_MODEL;
    const model = runtime.getModel(PROVIDER, modelId);
    if (!model) throw new Error(`Pi 的模型目录里没有 ${PROVIDER}/${modelId}`);

    // 自动整理：每个模型都在 COMPACT_AT_TOKENS 时触发（Pi 的触发条件是「上下文 > 窗口 − 预留」）
    const modelOverrides = Object.fromEntries(MODEL_IDS.map(id => {
      const window = runtime.getModel(PROVIDER, id)?.contextWindow ?? 1_000_000;
      return [`${PROVIDER}/${id}`, { reserveTokens: Math.max(window - COMPACT_AT_TOKENS, 16_384) }];
    }));
    const settingsManager = pi.SettingsManager.inMemory({
      compaction: { enabled: true, keepRecentTokens: KEEP_RECENT_TOKENS, modelOverrides },
      retry: { enabled: true, maxRetries: 3 },
    });

    const mode = opts.mode ?? 'chat';
    const interactive = opts.interactive ?? mode === 'chat';
    const bashAllowed = Boolean(opts.allowBash) && mode === 'chat';
    const agentDir = piAgentDir(opts.dataDir);
    const skillsDir = realOr(opts.skillsDir ?? DEFAULT_SKILLS_DIR);
    // 附件目录也能读：用户加的 PDF 转文字、文本文件都在这里
    const attachRoot = realOr(attachmentsDir(opts.dataDir));
    const readRoots = [wikiRoot, skillsDir, attachRoot];
    const wikiClaudeMd = new Set([join(wikiRoot, 'CLAUDE.md'), join(wikiRoot, 'AGENTS.md')]);

    // 界面事件与「等用户回答」的那几件
    const listeners = new Set<(event: WenjiEvent) => void>();
    const emit = (event: WenjiEvent) => {
      for (const listener of listeners) listener(event);
    };
    const pending = new Map<string, (value: boolean | AskAnswer[] | null) => void>();
    const waitForAnswer = (event: (id: string) => WenjiEvent, signal?: AbortSignal) =>
      new Promise<boolean | AskAnswer[] | null>(resolveAnswer => {
        const id = randomUUID();
        const done = (value: boolean | AskAnswer[] | null) => {
          pending.delete(id);
          signal?.removeEventListener('abort', onAbort);
          resolveAnswer(value);
        };
        const onAbort = () => done(null);
        signal?.addEventListener('abort', onAbort, { once: true });
        pending.set(id, done);
        emit(event(id));
      });
    const confirmBash = interactive
      ? async (command: string) => (await waitForAnswer(id => ({ type: 'confirm_request', id, command }))) === true
      : undefined;
    const ask = async (questions: AskQuestion[], signal?: AbortSignal) => {
      const value = await waitForAnswer(id => ({ type: 'question', id, questions }), signal);
      return Array.isArray(value) ? value : null;
    };

    const contextSource = opts.userContext === false || mode === 'background'
      ? null
      : opts.userContext ?? appContextSource(ports);
    const extensionFactories: ExtensionFactory[] = [
      guardExtension({ cwd: wikiRoot, readRoots, mode, bashAllowed, confirmBash }),
      ...(contextSource ? [userContextExtension(contextSource, lang)] : []),
    ];

    const resourceLoader = new pi.DefaultResourceLoader({
      cwd: wikiRoot,
      agentDir,
      settingsManager,
      // 不发现任何扩展、提示词模板、主题、默认位置的 skill：只用我们给的
      noExtensions: true,
      extensionFactories,
      noSkills: true,
      additionalSkillPaths: [skillsDir],
      noPromptTemplates: true,
      noThemes: true,
      systemPrompt: systemPrompt(lang),
      // 只带 wiki 根目录那一份 CLAUDE.md：上层目录、Pi 配置目录里的都不要
      agentsFilesOverride: base => ({ agentsFiles: base.agentsFiles.filter(f => wikiClaudeMd.has(realOr(f.path))) }),
    });
    await resourceLoader.reload();

    const sessionDir = sessionsDir(opts.dataDir);
    const choice = opts.session ?? 'new';
    const sessionManager = choice === 'memory'
      ? pi.SessionManager.inMemory(wikiRoot)
      : choice === 'continue'
        ? pi.SessionManager.continueRecent(wikiRoot, sessionDir)
        : choice === 'new'
          ? pi.SessionManager.create(wikiRoot, sessionDir)
          : pi.SessionManager.open(choice.open, sessionDir);

    const customTools: ToolDefinition[] = [
      ...createFsTools(pi, { cwd: wikiRoot, readRoots, withGrep: hasRipgrep(agentDir) }),
      ...createWenjiTools(lang, ports, opts.overrideTool),
      ...(interactive ? [askUserTool(ask, lang)] : []),
    ];
    // bash 用 Pi 自带的（工作目录 = wiki 根目录），放进清单才开
    const tools = [...customTools.map(t => t.name), ...(bashAllowed ? ['bash'] : [])];

    const { session } = await pi.createAgentSession({
      cwd: wikiRoot,
      agentDir,
      modelRuntime: runtime,
      model,
      thinkingLevel: opts.thinkingLevel ?? 'high',
      tools,
      customTools,
      resourceLoader,
      sessionManager,
      settingsManager,
    });

    const unsubscribe = session.subscribe(event => {
      for (const out of translateEvent(event)) emit(out);
      if (event.type === 'agent_settled') {
        const stats = session.getSessionStats();
        emit({ type: 'done', aborted: event.aborted, tokens: stats.tokens.total, cost: stats.cost });
      }
    });

    let current: WenjiModelId = modelId;
    return {
      session,
      wikiRoot,
      lang,
      get model() {
        return current;
      },
      tools,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async send(text, attachments = [], quote) {
        const atts = attachments.filter(a => isInside(realOr(a.path), attachRoot));
        const images = await Promise.all(atts.filter(a => a.kind === 'image').map(async a => ({
          type: 'image' as const,
          data: (await readFile(a.path)).toString('base64'),
          mimeType: a.mime ?? 'image/png',
        })));
        // 顺序：用户那句 → 引用段 → 附件段（回放时附件段连同其后 Pi 追加的图片说明一起拆掉，引用段再单独拆）
        const full = text + formatQuoteBlock(quote, lang) + formatAttachmentBlock(atts, lang);
        const opts = images.length > 0 ? { images } : {};
        if (session.isStreaming) await session.prompt(full, { ...opts, streamingBehavior: 'steer' });
        else await session.prompt(full, opts);
      },
      async stop() {
        for (const done of [...pending.values()]) done(null);
        await session.abort();
      },
      answer(id, value) {
        pending.get(id)?.(value);
      },
      async setModel(id) {
        const next = runtime.getModel(PROVIDER, id);
        if (!next) throw new Error(`Pi 的模型目录里没有 ${PROVIDER}/${id}`);
        await session.setModel(next);
        current = id;
      },
      dispose() {
        for (const done of [...pending.values()]) done(null);
        unsubscribe();
        listeners.clear();
        session.dispose();
        owned?.close();
      },
    };
  } catch (e) {
    owned?.close();
    throw e;
  }
}
