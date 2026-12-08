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
import { mkdirSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { AgentSession, ExtensionFactory, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { formatAttachmentBlock, formatContextBlock, formatQuoteBlock, type AgentAttachment, type AgentContext, type AgentNote, type AgentQuote } from '@reading/core/agent';
import { isResultBinding, type ResultBinding } from '@reading/core/assessment';
import { checkWikiFile } from '@reading/core/tools';
import { getAppDataDir } from '@reading/core/paths';
import type { DispatchPorts } from '@reading/mcp/dispatch';

import { appToolNames, defaultApps, type WenjiApp } from './apps/registry.js';
import { readPiSettings, skillsDir as piSkillsDir } from './config.js';
import { translateEvent, type WenjiEvent } from './events.js';
import { failureBreakerExtension } from './extensions/failureBreaker.js';
import { guardExtension, isInside, type SessionMode } from './extensions/guard.js';
import { contextTrimExtension } from './extensions/contextTrim.js';
import { dateRolloverExtension } from './extensions/dateRollover.js';
import { appContextSource, userContextExtension, type UserContextSource } from './extensions/userContext.js';
import {
  agentUsage, DEFAULT_MODEL, MissingApiKeyError, MODEL_IDS, resolveAgentModel, type ResolvedAgentModel, type WenjiModelId,
} from './models.js';
import { agentHome, attachmentsDir, piAgentDir, sessionsDir, workspaceDir } from './paths.js';
import { claudeMdForAgent, formatNote, NOTE_TYPE, systemPrompt, type Lang } from './prompt.js';
import { sandboxAvailable, writeSandboxProfile } from './sandbox.js';
import { askUserTool, type AskAnswer, type AskQuestion } from './tools/askUser.js';
import { createCodeTools } from './tools/codeTools.js';
import { deepseekPageFallback, fetchUrlTool } from './tools/fetchUrl.js';
import { createBookTextReader } from './tools/bookTextRead.js';
import { createFsTools, hasRipgrep } from './tools/fsTools.js';
import { ReadVersions, wikiServiceClient, type ServiceClient } from './tools/wikiWriter.js';
import { submitResultTool } from './tools/submitResult.js';
import { createWenjiTools, type ToolOverride } from './tools/tools.js';
import { activateTools, loadedFromBranch, toolLoadModeFrom, toolSearchTool, type ToolLoadMode } from './tools/toolSearch.js';
import { webSearchTool } from './tools/webSearch.js';

type PiModule = typeof import('@earendil-works/pi-coding-agent');

/** 配置目录 .pi/skills 里的 skill（速递、交互模块，插件打包也从这里取）；目录怎么找见 config.ts */
export const DEFAULT_SKILLS_DIR = piSkillsDir();

/** 上下文到这么多 token 就自动整理（两个模型窗口都是 100 万，太长又慢又贵，回答也会变差） */
export const COMPACT_AT_TOKENS = 100_000;
/** 整理时保留最近这么多 token 的原文。实际生效的是 .pi/settings.json 里的 keepRecentTokens，两边由测试钉成一致 */
export const KEEP_RECENT_TOKENS = 20_000;

export type ThinkingLevel = 'off' | 'low' | 'high' | 'max';

/** 会话文件里记结果去处的那条自定义记录（不发给模型） */
export const RESULT_BINDING_ENTRY = 'wenji.result-binding';

/**
 * 结果去处：会话带它才有 submit_result。新会话给 binding（记进会话文件）；打开老会话可以不给，按会话文件里记的恢复，
 * 都没有就不加这件工具。submit 收到的是校验、整理过的结果
 */
export interface ResultChannel {
  binding?: ResultBinding;
  submit(value: unknown, binding: ResultBinding): void;
}

/** 会话记录里最后记下的结果去处 */
export function bindingInEntries(entries: readonly unknown[]): ResultBinding | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as { type?: unknown; customType?: unknown; data?: unknown } | null;
    if (e?.type === 'custom' && e.customType === RESULT_BINDING_ENTRY && isResultBinding(e.data)) return e.data;
  }
  return null;
}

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
  /** 会话文件放哪；默认 agent/sessions（后台任务放 agent/sessions/tasks，见 paths.ts） */
  sessionDir?: string;
  /**
   * 只读任务（模块请助手做事）：守门只放行读文件、读订阅、看地图、读网页、搜索，写文件、写库一律拦（见 guard.ts）；
   * 结果用 submit_result 交回（见 result）。不看 interactive 也给 fetch_url（任务可能要读课程链接）
   */
  readOnly?: boolean;
  /** 工具分发的依赖；默认直开用户的库（不跑迁移）+ 转发给在跑的 app */
  ports?: DispatchPorts;
  skillsDir?: string;
  /**
   * 执行命令；app 对话里始终传 true，命令行、评测默认不给。只在对话里生效：给 bash，在 wiki 根目录里跑，
   * 每条命令要用户点允许（macOS 上套沙箱，可以选「本次对话都允许」）。write / edit 不看它，一直给（后台没有 edit）
   */
  allowBash?: boolean;
  /** 有没有人能回答确认和提问；默认对话 = 有、后台 = 没有（没有时不给 ask_user，命令一律不允许） */
  interactive?: boolean;
  /** 每轮附一行「用户在哪」的来源；默认问在跑的 app，false = 不附（评测要可复现） */
  userContext?: UserContextSource | false;
  /** 换掉某次工具调用的执行（评测台的 dry 模式用） */
  overrideTool?: ToolOverride;
  /** 应用注册表（工具由 tool_search 按需加载）；默认 defaultApps：生产为空，WENJI_FAKE_APP=1 时带演示应用 */
  apps?: WenjiApp[];
  /**
   * 中途加载应用工具的接法：activate = 加进模型的工具清单；inline = 清单不变、完整定义作为 tool_search 的结果返回。
   * 默认看环境变量 WENJI_TOOL_LOAD_MODE（activate | inline），再默认 activate。见 tools/toolSearch.ts
   */
  toolLoadMode?: ToolLoadMode;
  /** 结果去处（后台任务、模块打开的对话）；见 ResultChannel */
  result?: ResultChannel;
}

export interface WenjiAgent {
  session: AgentSession;
  wikiRoot: string;
  lang: Lang;
  model: WenjiModelId;
  /** 实际开着的工具名（grep 要看本机有没有 rg）；应用的工具不在里面，tool_search 加载后才开 */
  tools: string[];
  /** 这次用的中途加载接法 */
  toolLoadMode: ToolLoadMode;
  /** 这段会话的结果去处；没有绑定为 null */
  binding: ResultBinding | null;
  /** 界面事件（见 events.ts）；返回取消订阅 */
  subscribe(listener: (event: WenjiEvent) => void): () => void;
  /**
   * 发一句话。空闲时开始新的一轮，跑完才 resolve；生成中再发，按「做完当前这步再插进来」处理。
   * 附件：图片直接给模型看，其他的在这句话末尾附一段说明（路径），助手自己用 read 读。
   */
  /** quote：「AI 伴读」带过来的那段原文与出处；context：模块打开对话时附带的数据 */
  send(text: string, attachments?: AgentAttachment[], quote?: AgentQuote, context?: AgentContext): Promise<void>;
  /** 停止：没回答的确认当作拒绝、提问当作跳过，然后中止 */
  stop(): Promise<void>;
  /** 回答确认（true / false / 'session' = 本次对话都允许）或提问（每题一个答案，null = 跳过） */
  answer(id: string, value: ConfirmAnswer | AskAnswer[] | null): void;
  setModel(id: WenjiModelId): Promise<void>;
  /** 记一条界面上发生的事（撤销这一轮等）进会话：不触发回答，下一轮随历史发给模型 */
  note(note: AgentNote): Promise<void>;
  dispose(): void;
}

/** 确认条的回答：允许、拒绝、本次对话都允许 */
export type ConfirmAnswer = boolean | 'session';

type AnswerValue = ConfirmAnswer | AskAnswer[] | null;

/**
 * 执行命令前的确认：逐条问用户；选了「本次对话都允许」后这个会话里不再问。
 * 「本次对话都允许」只在套了沙箱时给：边界由系统守着，才敢不逐条问。
 */
export function commandConfirmer(
  allowAll: boolean,
  ask: (command: string, allowAll: boolean) => Promise<AnswerValue>,
): (command: string) => Promise<boolean> {
  let approvedAll = false;
  return async command => {
    if (approvedAll) return true;
    const value = await ask(command, allowAll);
    if (value === 'session' && allowAll) approvedAll = true;
    return value === true || approvedAll;
  };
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
  // 只读连库（架构 v2）：写一律经 app（知识库服务独占写）；识字回写逐页文字经服务的 books.savePages
  const db = await openAppDb(dataDir, { readOnly: true });
  const { routeToolCalls, serviceDeps } = await import('./toolService.js');
  return {
    // 主题工具：接上了服务端口就交给服务执行（toolService.ts），其余经本地端口交给 app
    ports: { deps: serviceDeps(createNodeToolDeps(db)), isAppRunning, callApp: routeToolCalls(callApp) },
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

    // 模型配置与 Key：桌面 app 里向知识库服务取（网关在服务里），命令行 / 评测台本进程查网关；opts.apiKey 是所选模型那家的
    const modelId = opts.model ?? DEFAULT_MODEL;
    const refs = Object.fromEntries(
      await Promise.all(MODEL_IDS.map(async id => [id, await resolveAgentModel(id)] as const)),
    ) as Record<WenjiModelId, ResolvedAgentModel>;
    const modelRef = (id: WenjiModelId) => refs[id];
    const mainProvider = refs[modelId].provider;
    const apiKey = opts.apiKey ?? refs[modelId].apiKey;
    if (!apiKey) throw new MissingApiKeyError(mainProvider);
    /** 各服务商的 Key（同一家只取一次） */
    const providerKeys = new Map<string, string>([[mainProvider, apiKey]]);
    for (const ref of Object.values(refs)) {
      if (ref.apiKey && !providerKeys.has(ref.provider)) providerKeys.set(ref.provider, ref.apiKey);
    }

    // 模型与 Key：凭据只放内存，模型目录不联网刷新
    const runtime = await pi.ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    for (const [provider, key] of providerKeys) await runtime.setRuntimeApiKey(provider, key);
    const piModel = (id: WenjiModelId) => {
      const ref = modelRef(id);
      return runtime.getModel(ref.provider, ref.model);
    };
    const model = piModel(modelId);
    if (!model) throw new Error(`Pi 的模型目录里没有 ${modelRef(modelId).provider}/${modelRef(modelId).model}`);

    // 自动整理：每个模型都在 COMPACT_AT_TOKENS 时触发（Pi 的触发条件是「上下文 > 窗口 − 预留」）
    const modelOverrides = Object.fromEntries(MODEL_IDS.map(id => {
      const window = piModel(id)?.contextWindow ?? 1_000_000;
      return [`${modelRef(id).provider}/${modelRef(id).model}`, { reserveTokens: Math.max(window - COMPACT_AT_TOKENS, 16_384) }];
    }));
    const piSettings = readPiSettings();
    const settingsManager = pi.SettingsManager.inMemory({
      ...piSettings,
      compaction: { ...piSettings.compaction, modelOverrides },
    });

    const mode = opts.mode ?? 'chat';
    const interactive = opts.interactive ?? mode === 'chat';
    const bashAllowed = Boolean(opts.allowBash) && mode === 'chat';
    const agentDir = piAgentDir(opts.dataDir);
    const skillsDir = realOr(opts.skillsDir ?? DEFAULT_SKILLS_DIR);
    // 附件目录也能读：用户加的 PDF 转文字、文本文件都在这里
    const attachRoot = realOr(attachmentsDir(opts.dataDir));
    // 执行命令：工作区（下载、中间文件，能读能写）+ macOS 上的沙箱规则（wiki 根目录也可写）
    const workspace = bashAllowed ? realOr(workspaceDir(opts.dataDir)) : null;
    let sandboxProfile: string | null = null;
    if (workspace) {
      mkdirSync(workspace, { recursive: true });
      if (sandboxAvailable()) {
        sandboxProfile = writeSandboxProfile(agentHome(opts.dataDir), {
          workspace,
          wikiRoot,
          appDataDir: opts.dataDir ?? getAppDataDir(),
          attachments: attachRoot,
        });
      }
    }
    // 位置行里太长的选中文字落在这里，助手用 read 读（没开执行命令时工作区不可读，这个子目录单独放行）
    const contextTmpRaw = join(workspaceDir(opts.dataDir), 'tmp');
    mkdirSync(contextTmpRaw, { recursive: true });
    const contextTmp = realOr(contextTmpRaw);
    const readRoots = [wikiRoot, skillsDir, attachRoot, ...(workspace ? [workspace] : []), contextTmp];
    const wikiClaudeMd = new Set([join(wikiRoot, 'CLAUDE.md'), join(wikiRoot, 'AGENTS.md')]);

    // 界面事件与「等用户回答」的那几件
    const listeners = new Set<(event: WenjiEvent) => void>();
    const emit = (event: WenjiEvent) => {
      for (const listener of listeners) listener(event);
    };
    const pending = new Map<string, (value: AnswerValue) => void>();
    const waitForAnswer = (event: (id: string) => WenjiEvent, signal?: AbortSignal) =>
      new Promise<AnswerValue>(resolveAnswer => {
        const id = randomUUID();
        const done = (value: AnswerValue) => {
          pending.delete(id);
          signal?.removeEventListener('abort', onAbort);
          resolveAnswer(value);
        };
        const onAbort = () => done(null);
        signal?.addEventListener('abort', onAbort, { once: true });
        pending.set(id, done);
        emit(event(id));
      });
    const allowAll = sandboxProfile !== null;
    // 2026-11-21 起照 Pi 的做法：对话里的命令直接执行，不再逐条问（还没有用户，安全收紧往后放）。
    // 边界靠 macOS 沙箱（不弹窗），资料库的误改靠 git 历史找回。commandConfirmer 留着，以后恢复确认时直接接回来
    const confirmBash = bashAllowed ? async () => true : undefined;
    // 别的确认（扫描版 PDF 识字）：同一个确认条，note 是给用户看的说明（界面有 note 时显示它而不是 command），不给「本次对话都允许」
    const confirmWithNote = interactive
      ? async (command: string, note: string, signal?: AbortSignal) =>
        (await waitForAnswer(id => ({ type: 'confirm_request', id, command, note }), signal)) === true
      : undefined;
    // 搜索、读网页兜底、识字用的 DeepSeek Key：与对话同一把
    // 联网搜索、读网页兜底、扫描版 OCR 走 DeepSeek 自家接口，用 DeepSeek 的 Key
    const deepseekKey = async () => providerKeys.get('deepseek');
    const ask = async (questions: AskQuestion[], signal?: AbortSignal) => {
      const value = await waitForAnswer(id => ({ type: 'question', id, questions }), signal);
      return Array.isArray(value) ? value : null;
    };

    const startedAt = new Date();
    const contextSource = opts.userContext === false || mode === 'background'
      ? null
      : opts.userContext ?? appContextSource(ports);
    const extensionFactories: ExtensionFactory[] = [
      guardExtension({ cwd: wikiRoot, readRoots, mode, bashAllowed, workspace: workspace ?? undefined, confirmBash, readOnly: opts.readOnly }),
      // 重复失败熔断：同样的失败第二次提醒换办法，对同一个对象第三次直接拦下（见 extensions/failureBreaker.ts）
      failureBreakerExtension(lang),
      ...(contextSource ? [userContextExtension(contextSource, lang, { tmpDir: contextTmp })] : []),
      // 跨天补报日期：系统提示词里的日期开会话时定下（见 extensions/dateRollover.ts）
      dateRolloverExtension(lang, startedAt),
      // 发给模型前给历史瘦身：旧位置行缩短、几轮前的大工具结果只留开头（见 extensions/contextTrim.ts）
      contextTrimExtension(lang),
    ];

    const apps = opts.apps ?? defaultApps(lang);
    const toolLoadMode = opts.toolLoadMode ?? toolLoadModeFrom(process.env.WENJI_TOOL_LOAD_MODE);
    // 会话建好后才有 session；tool_search 加载时经这里设 active
    let loadInto: ((names: string[]) => void) | null = null;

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
      systemPrompt: systemPrompt(lang, startedAt, workspace ? { workspace, sandboxed: allowAll } : undefined, apps),
      // 只带 wiki 根目录那一份 CLAUDE.md，而且只带用户区（见 claudeMdForAgent）：上层目录、Pi 配置目录里的都不要
      agentsFilesOverride: base => ({
        agentsFiles: base.agentsFiles
          .filter(f => wikiClaudeMd.has(realOr(f.path)))
          .flatMap(f => {
            const content = claudeMdForAgent(f.content);
            return content ? [{ path: f.path, content }] : [];
          }),
      }),
    });
    await resourceLoader.reload();

    const sessionDir = opts.sessionDir ?? sessionsDir(opts.dataDir);
    const choice = opts.session ?? 'new';
    const sessionManager = choice === 'memory'
      ? pi.SessionManager.inMemory(wikiRoot)
      : choice === 'continue'
        ? pi.SessionManager.continueRecent(wikiRoot, sessionDir)
        : choice === 'new'
          ? pi.SessionManager.create(wikiRoot, sessionDir)
          : pi.SessionManager.open(choice.open, sessionDir);

    // 结果去处：新给的记进会话文件（不发给模型），打开老会话按记录恢复
    const channel = opts.result;
    const binding = channel ? channel.binding ?? bindingInEntries(sessionManager.getEntries()) : null;
    if (channel?.binding) sessionManager.appendCustomEntry(RESULT_BINDING_ENTRY, channel.binding);

    // 文件和通用：read / write / edit / bash（没有 bash 时换成 grep / find / ls）/ ask_user / tool_search；
    // 深读：check_feeds / manage_feeds / transcribe_media / import_file / check_maps / fetch_url / web_search。
    // Pi 自带的 tool_search、codemode、MCP 是内置扩展，SDK 会话不加载（noExtensions 也关着），这里的 tool_search 是自己写的
    // 这个会话读过的 wiki 页面版本：read 记、write / edit 凭它带指纹（见 tools/wikiWriter.ts）
    const readVersions = new ReadVersions();
    const customTools: ToolDefinition[] = [
      ...createFsTools(pi, {
        cwd: wikiRoot,
        readRoots,
        withGrep: hasRipgrep(agentDir),
        // 有 bash 时只给 read（看目录、找文件、搜内容都用 bash，和 Pi 默认的四件一样）；没有 bash 才补 ls / find / grep
        listing: !bashAllowed,
        versions: readVersions,
        bookTexts: createBookTextReader({
          wikiRoot,
          deps: ports.deps,
          lang,
          ocr: { getKey: deepseekKey, confirm: confirmWithNote },
        }),
      }),
      ...createCodeTools(pi, {
        wikiRoot,
        workspace,
        sandboxProfile,
        createOnly: mode === 'background',
        checkWikiFile: (rel, content, before) => checkWikiFile(rel, content, before, ports.deps, lang),
        versions: readVersions,
        override: opts.overrideTool,
        lang,
      }),
      ...(interactive ? [askUserTool(ask, lang)] : []),
      ...(binding && channel ? [submitResultTool(binding.kind, lang, value => channel.submit(value, binding))] : []),
      ...createWenjiTools(lang, ports, opts.overrideTool),
      ...(interactive || opts.readOnly ? [fetchUrlTool(lang, undefined, deepseekPageFallback(deepseekKey, lang))] : []),
      webSearchTool(lang, deepseekKey, { override: opts.overrideTool }),
      toolSearchTool({ apps, lang, mode: toolLoadMode, load: names => loadInto?.(names) }),
    ];
    const tools = customTools.map(t => t.name);
    // 应用工具注册成 deferred：在白名单里（否则 Pi 不注册），但不开，等 tool_search 加载
    const appTools: ToolDefinition[] = apps.flatMap(app => app.tools.map(tool => ({ ...tool.definition, exposure: 'deferred' as const })));

    const { session } = await pi.createAgentSession({
      cwd: wikiRoot,
      agentDir,
      modelRuntime: runtime,
      model,
      thinkingLevel: opts.thinkingLevel ?? 'high',
      tools: [...tools, ...appToolNames(apps)],
      customTools: [...customTools, ...appTools],
      resourceLoader,
      sessionManager,
      settingsManager,
    });

    loadInto = names => activateTools(session, names);
    // 白名单里点名的工具 Pi 一律开着（不看 exposure）：应用工具先全关，再照会话记录里 tool_search 的结果
    // 恢复加载过的（从磁盘重开的会话；新对话这里是空的）
    const appToolSet = new Set(appToolNames(apps));
    const restored = loadedFromBranch(session.sessionManager.getBranch()).filter(name => appToolSet.has(name));
    session.setActiveToolsByName([...session.getActiveToolNames().filter(name => !appToolSet.has(name)), ...restored]);

    // 本轮用量：Pi 给会话累计值，记增量；计时从这一轮发出算起
    const initialStats = session.getSessionStats();
    let lastStats = { ...initialStats.tokens, cost: initialStats.cost };
    let turnStartedAt = Date.now();
    const unsubscribe = session.subscribe(event => {
      for (const out of translateEvent(event)) emit(out);
      if (event.type === 'agent_settled') {
        const stats = session.getSessionStats();
        // 用量记进网关的计量器：Pi 给的是整个会话的累计，这里记本轮的增量
        const ref = modelRef(current);
        agentUsage.record({
          at: turnStartedAt, source: 'agent', task: 'agent', provider: ref.provider, model: ref.model,
          usage: {
            promptTokens: stats.tokens.input - lastStats.input,
            completionTokens: stats.tokens.output - lastStats.output,
            totalTokens: stats.tokens.total - lastStats.total,
          },
          costUsd: stats.cost - lastStats.cost,
          ok: true,
          ms: Date.now() - turnStartedAt,
        });
        lastStats = { ...stats.tokens, cost: stats.cost };
        const done = { type: 'done' as const, aborted: event.aborted, tokens: stats.tokens.total, cost: stats.cost };
        // 这一轮的检查点收尾（W3）：改过文件就带上，界面出「撤销这一轮」；收尾失败不拦 done
        const turn = openCheckpoint;
        openCheckpoint = null;
        if (!turn) emit(done);
        else {
          void endCheckpoint(turn).then(
            checkpoint => emit(checkpoint && checkpoint.files.length > 0 ? { ...done, checkpoint } : done),
            () => emit(done),
          );
        }
      }
    });

    /**
     * 每轮检查点（W3）：一轮开始请服务提交现状当基线、记这一轮动到的文件，结束合成一个提交。
     * 没有服务端口（命令行、评测台）或服务没响应就不记，照常干活
     */
    let openCheckpoint: { id: string; client: ServiceClient } | null = null;
    const beginCheckpoint = async (prompt: string): Promise<void> => {
      const client = wikiServiceClient();
      if (!client) return;
      try {
        const { id, undoable } = await client.call('checkpoints.begin', { sessionId: session.sessionManager.getSessionId(), prompt });
        openCheckpoint = undoable ? { id, client } : null;
        if (!undoable) await client.call('checkpoints.end', { id }).catch(() => {});
      } catch {
        openCheckpoint = null;
      }
    };
    const endCheckpoint = async (turn: { id: string; client: ServiceClient }): Promise<{ id: string; files: string[] } | null> => {
      const out = await turn.client.call('checkpoints.end', { id: turn.id });
      return out.undoable ? { id: out.id, files: out.files } : null;
    };

    let current: WenjiModelId = modelId;
    return {
      session,
      wikiRoot,
      lang,
      get model() {
        return current;
      },
      tools,
      toolLoadMode,
      binding,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async send(text, attachments = [], quote, context) {
        const atts = attachments.filter(a => isInside(realOr(a.path), attachRoot));
        const images = await Promise.all(atts.filter(a => a.kind === 'image').map(async a => ({
          type: 'image' as const,
          data: (await readFile(a.path)).toString('base64'),
          mimeType: a.mime ?? 'image/png',
        })));
        // 顺序：用户那句 → 引用段 → 附带上下文 → 附件段（回放时附件段连同其后 Pi 追加的图片说明一起拆掉，引用段、上下文再单独拆）
        const full = text + formatQuoteBlock(quote, lang) + formatContextBlock(context, lang) + formatAttachmentBlock(atts, lang);
        const opts = images.length > 0 ? { images } : {};
        if (session.isStreaming) await session.prompt(full, { ...opts, streamingBehavior: 'steer' });
        else {
          turnStartedAt = Date.now();
          await beginCheckpoint(text);
          try {
            await session.prompt(full, opts);
          } catch (e) {
            // 没走到 agent_settled 就失败了：检查点照样收尾，免得服务一直以为助手还在跑
            const turn = openCheckpoint;
            openCheckpoint = null;
            if (turn) await endCheckpoint(turn).catch(() => null);
            throw e;
          }
        }
      },
      async stop() {
        for (const done of [...pending.values()]) done(null);
        await session.abort();
      },
      answer(id, value) {
        pending.get(id)?.(value);
      },
      async setModel(id) {
        const next = piModel(id);
        if (!next) throw new Error(`Pi 的模型目录里没有 ${modelRef(id).provider}/${modelRef(id).model}`);
        await session.setModel(next);
        current = id;
      },
      async note(note) {
        const content = formatNote(note, lang);
        if (!content) return;
        // 不触发回答；正在生成时 Pi 等这一轮结束再记（插在工具调用和结果之间会被模型服务拒）
        await session.sendCustomMessage({ customType: NOTE_TYPE, content, display: false }, { triggerTurn: false });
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
