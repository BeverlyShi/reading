/**
 * 评测平台 → app 的指令通道（dev-only）。
 *
 * 平台服务端往 AppData/dev-logs/investment-coverage-evals/ 写 eval-command.json，
 * 本模块每 2s 轮询：读到新指令就执行（跑评测/停止/导出题目集/Prompt 实验/切分支后跑），
 * 执行状态写回 eval-command-ack.json 供平台展示；同时持续写 app-heartbeat.json
 * （当前分支/sha/dirty/本地分支列表），平台以此显示"执行环境"并判断 app 是否在线。
 *
 * 切分支的两段式续接：start / prompt-config / prompt-test 指令带 targetBranch 且 ≠ 当前分支时，先写 ack=switching
 * 再调 preview_switch——切换会触发前端重载（Rust 变更时整个进程重启），本模块随页面
 * 重新加载后再次轮询，看到「ack=switching 且分支已就位」就续接进入跑批。指令文件在
 * ack 落 done/error 前一直保留，重载不丢指令。
 */
import { isTauri } from '../env';
import { getEvalRunStatus } from './evalRunStatus';

const EVALS_DIR = 'dev-logs/investment-coverage-evals';
const COMMAND_FILE = `${EVALS_DIR}/eval-command.json`;
const ACK_FILE = `${EVALS_DIR}/eval-command-ack.json`;
const HEARTBEAT_FILE = `${EVALS_DIR}/app-heartbeat.json`;

/**
 * 研究环实验台的三个指令共用一组参数，与探测环的 prompt-* 并列（见 researchPromptLab.ts）。
 * 会话列表不在其列：那是纯数据，平台直接读库（/api/research-sessions），不占指令通道。
 */
type ResearchPromptAction =
  | 'research-prompt-config'
  | 'research-prompt-test'
  | 'research-prompt-import';

interface EvalCommand {
  id: string;
  action: 'start' | 'stop' | 'export-questions' | 'prompt-config' | 'prompt-test' | ResearchPromptAction;
  createdAt: string;
  params?: {
    questionIds?: string[];
    agent?: 'legacy' | 'v2';
    skipJudge?: boolean;
    targetBranch?: string | null;
    context?: import('../agentV2/protocol').ProbeContext;
    candidatePrompt?: string;
    candidateTools?: object[];
    includeBaseline?: boolean;
    /** 研究环：单轮定格的完整输入（契约 + 已有轮次 + 轮次类型 + 预算余量） */
    researchInput?: import('./researchPromptLab').ResearchLabInput;
    /** 研究环导入：从哪个真实会话取底稿，定格在第几轮之前 */
    researchSessionId?: string;
    upToTurn?: number;
  };
}

interface EvalCommandAck {
  id: string;
  state: 'received' | 'switching' | 'running' | 'done' | 'error';
  error?: string;
  updatedAt: string;
}

interface PreviewGitState {
  isPreview: boolean;
  headSha: string;
  currentBranch: string | null;
  dirty: boolean;
  branches: Array<{ name: string; sha: string; subject: string; committedAt: number }>;
}

declare global {
  interface Window {
    __evalCommandWatcher?: boolean;
  }
}

async function fsApi() {
  return import('@tauri-apps/plugin-fs');
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    const { readTextFile, BaseDirectory } = await fsApi();
    return JSON.parse(await readTextFile(path, { baseDir: BaseDirectory.AppData })) as T;
  } catch {
    return null;
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  const { mkdir, writeTextFile, BaseDirectory } = await fsApi();
  await mkdir(EVALS_DIR, { baseDir: BaseDirectory.AppData, recursive: true }).catch(() => {});
  await writeTextFile(path, JSON.stringify(data, null, 2), {
    baseDir: BaseDirectory.AppData,
    create: true,
  });
}

async function gitState(): Promise<PreviewGitState | null> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<PreviewGitState>('preview_git_state');
  } catch {
    return null;
  }
}

async function writeAck(id: string, state: EvalCommandAck['state'], error?: string): Promise<void> {
  await writeJson(ACK_FILE, {
    id,
    state,
    ...(error ? { error } : {}),
    updatedAt: new Date().toISOString(),
  } satisfies EvalCommandAck).catch(() => {});
}

export type BranchGate =
  | { kind: 'ready' }
  | { kind: 'wait' }
  | { kind: 'switch' }
  | { kind: 'error'; message: string };

/**
 * 「指令要求的分支 vs app 当前分支」的纯判定，抽出来是为了能脱离 Tauri 单测。
 * wait = 本指令已经发起过切换但分支还没就位（重编译/重载途中），本轮什么都不做。
 */
export function branchGateDecision(
  git: PreviewGitState | null,
  ack: EvalCommandAck | null,
  commandId: string,
  target: string,
): BranchGate {
  if (!git) return { kind: 'error', message: '取不到 git 状态（非 Tauri 环境？），无法校验分支' };
  if (git.currentBranch === target) return { kind: 'ready' };
  if (!git.isPreview) {
    return {
      kind: 'error',
      message: `当前 app 非预览 worktree（在 ${git.currentBranch ?? git.headSha.slice(0, 7)}），无法自动切到 ${target}，请手动切换后重试`,
    };
  }
  if (ack?.id === commandId && ack.state === 'switching') return { kind: 'wait' };
  return { kind: 'switch' };
}

/** 执行分支闸门：true=分支已就位可继续执行指令；false=本轮到此为止（ack 已写好）。 */
async function ensureBranch(cmd: EvalCommand, ack: EvalCommandAck | null, target: string): Promise<boolean> {
  const gate = branchGateDecision(await gitState(), ack, cmd.id, target);
  if (gate.kind === 'ready') return true;
  if (gate.kind === 'wait') return false;
  if (gate.kind === 'error') {
    await writeAck(cmd.id, 'error', gate.message);
    return false;
  }
  await writeAck(cmd.id, 'switching');
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('preview_switch', { branch: target });
    // 切换成功即将触发重载/重启；本轮不再继续，重载后由「ack=switching+分支就位」续接。
  } catch (error) {
    await writeAck(cmd.id, 'error', `切分支失败：${error instanceof Error ? error.message : String(error)}`);
  }
  return false;
}

const KNOWN_ACTIONS: readonly string[] = [
  'start', 'stop', 'export-questions',
  'prompt-config', 'prompt-test',
  'research-prompt-config', 'research-prompt-test', 'research-prompt-import',
];

/**
 * 平台页面是浏览器里的长驻标签页，很容易比 app 旧（或新）一个版本，发来 app 已经下线
 * 或还没实现的 action。这种指令必须显式失败：handleCommand 末尾是「跑全量评测」分支，
 * 认不出的 action 一路落下去就成了真去跑一整批评测（烧配额、写 run 文件），而且报错还
 * 会伪装成跑批自己的错误。2026-08-09 实际发生过——下线的 research-prompt-sessions 落
 * 到跑批分支，用户看到的却是「未找到主题"压力管理与脑健康"」。
 */
export function isKnownCommandAction(action: string): boolean {
  return KNOWN_ACTIONS.includes(action);
}

/** 单个指令的执行体。busy 由外层 tick 管理。 */
async function handleCommand(cmd: EvalCommand, ack: EvalCommandAck | null): Promise<void> {
  if (!isKnownCommandAction(cmd.action)) {
    await writeAck(cmd.id, 'error', `app 不认识指令“${cmd.action}”：平台页面与 app 版本不一致，刷新平台页面后重试`);
    return;
  }

  if (cmd.action === 'prompt-config' || cmd.action === 'prompt-test') {
    // Prompt 实验台同样能指定代码版本：先把 app 切到目标分支再执行——promptLab 直接引用
    // 运行时的 PROBE_SYSTEM_PROMPT / FIRST_TURN_TOOLS，切完读到的自然就是那条分支的定义。
    const promptTarget = cmd.params?.targetBranch || null;
    if (promptTarget && !(await ensureBranch(cmd, ack, promptTarget))) return;
    await writeAck(cmd.id, 'running');
    try {
      const { persistPromptLabResult, promptLabConfig, runPromptLabTest } = await import('./promptLab');
      const result = cmd.action === 'prompt-config'
        ? promptLabConfig(cmd.id, cmd.params?.context)
        : await runPromptLabTest(cmd.id, cmd.createdAt, {
            context: cmd.params?.context as import('../agentV2/protocol').ProbeContext,
            candidatePrompt: cmd.params?.candidatePrompt ?? '',
            candidateTools: cmd.params?.candidateTools ?? [],
            includeBaseline: cmd.params?.includeBaseline !== false,
          });
      await persistPromptLabResult(result);
      await writeAck(cmd.id, 'done');
    } catch (error) {
      await writeAck(cmd.id, 'error', error instanceof Error ? error.message : String(error));
    }
    return;
  }

  if (
    cmd.action === 'research-prompt-config' || cmd.action === 'research-prompt-test'
    || cmd.action === 'research-prompt-import'
  ) {
    // 与探测环同款两段式切分支：researchPromptLab 直接引用运行时的 RESEARCHER_SYSTEM_PROMPT /
    // researchPhaseTools，切完读到的自然就是那条分支的定义。
    const target = cmd.params?.targetBranch || null;
    if (target && !(await ensureBranch(cmd, ack, target))) return;
    await writeAck(cmd.id, 'running');
    try {
      const lab = await import('./researchPromptLab');
      let result: import('./researchPromptLab').ResearchPromptLabResult;
      if (cmd.action === 'research-prompt-import') {
        result = await lab.researchPromptLabImport(
          cmd.id,
          cmd.params?.researchSessionId ?? '',
          cmd.params?.upToTurn,
        );
      } else if (cmd.action === 'research-prompt-config') {
        result = lab.researchPromptLabConfig(cmd.id, cmd.params?.researchInput);
      } else {
        result = await lab.runResearchPromptLabTest(cmd.id, cmd.createdAt, {
          input: cmd.params?.researchInput as import('./researchPromptLab').ResearchLabInput,
          candidatePrompt: cmd.params?.candidatePrompt ?? '',
          candidateTools: cmd.params?.candidateTools ?? [],
          includeBaseline: cmd.params?.includeBaseline !== false,
        });
      }
      await lab.persistResearchPromptLabResult(result);
      await writeAck(cmd.id, 'done');
    } catch (error) {
      await writeAck(cmd.id, 'error', error instanceof Error ? error.message : String(error));
    }
    return;
  }

  if (cmd.action === 'export-questions') {
    const { exportQuestionOverrideTemplate } = await import('./investmentQuestionOverride');
    await exportQuestionOverrideTemplate();
    await writeAck(cmd.id, 'done');
    return;
  }

  if (cmd.action === 'stop') {
    const { requestEvalStop } = await import('./runInvestmentCoverageEvals');
    requestEvalStop();
    await writeAck(cmd.id, 'done');
    return;
  }

  const params = cmd.params ?? {};
  if (getEvalRunStatus().state === 'running') {
    // 重载后 ack 仍是 running 的孤儿态在 tick 里单独处理；这里是"新指令撞上进行中评测"。
    await writeAck(cmd.id, 'error', '已有评测在运行中');
    return;
  }

  const target = params.targetBranch || null;
  if (target && !(await ensureBranch(cmd, ack, target))) return;

  await writeAck(cmd.id, 'running');
  try {
    const { runInvestmentCoverageEvals } = await import('./runInvestmentCoverageEvals');
    await runInvestmentCoverageEvals({
      only: params.questionIds?.length ? params.questionIds.join(',') : undefined,
      agent: params.agent ?? 'v2',
      skipJudge: params.skipJudge === true,
    });
    await writeAck(cmd.id, 'done');
  } catch (error) {
    await writeAck(cmd.id, 'error', error instanceof Error ? error.message : String(error));
  }
}

let busy = false;

async function tick(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const git = await gitState();
    // BEV-368：主题切换 UI 需要「内容库有哪些主题」，同源用 getAllTopics（与
    // runInvestmentCoverageEvals.ts resolveTopicContext 一致）；取不到就写空数组，
    // 别让心跳因为这一项失败而整体挂掉。
    const topics = await import('../bookService')
      .then(m => m.getAllTopics())
      .then(list => list.map(t => t.name))
      .catch(() => []);
    await writeJson(HEARTBEAT_FILE, {
      at: new Date().toISOString(),
      isPreview: git?.isPreview ?? false,
      headSha: git?.headSha ?? null,
      currentBranch: git?.currentBranch ?? null,
      dirty: git?.dirty ?? false,
      branches: git?.branches ?? [],
      evalState: getEvalRunStatus().state,
      topics,
    }).catch(() => {});

    const cmd = await readJson<EvalCommand>(COMMAND_FILE);
    if (!cmd?.id || !cmd.action) return;
    const ack = await readJson<EvalCommandAck>(ACK_FILE);

    if (ack?.id === cmd.id) {
      if (ack.state === 'done' || ack.state === 'error') return; // 已消费
      if (ack.state === 'running' || ack.state === 'received') {
        // 孤儿 running：ack 说在跑但本进程没有在跑 → 上一次执行被重载打断。
        if (getEvalRunStatus().state !== 'running') {
          await writeAck(cmd.id, 'error', '评测执行中应用发生重载，本批次中断（已跑完的题保留在 run 文件里）');
        }
        return;
      }
      // switching → 交给 handleCommand 续接判断分支是否就位。
    }
    await handleCommand(cmd, ack);
  } finally {
    busy = false;
  }
}

export function registerEvalCommandWatcher(): void {
  if (!import.meta.env.DEV || typeof window === 'undefined' || !isTauri()) return;
  if (window.__evalCommandWatcher) return; // HMR/重复挂载防护
  window.__evalCommandWatcher = true;
  setInterval(() => { void tick(); }, 2000);
  console.log('%c[Eval Command] 平台指令通道已就绪（2s 轮询）', 'color:#79818F');
}
