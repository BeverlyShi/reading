/**
 * 原子命令的意图日志。契约里标 atomic 的命令（topics.create/rename/delete、files.move/rename/delete、
 * books.delete、books.moveToTopic）同时动 SQLite 与 wiki 文件（或多个文件），SQLite 事务管不到文件。
 * 对调用方的承诺：成功 = 全部生效；抛错 = 什么都没变（或已回滚）；app 崩在半路，下次启动补完或回滚。
 *
 * 做法（经典的 redo/undo 日志）：
 *   1. 命令先把「要做什么」（op + 已经解析好的全部参数）落盘成一个意图文件，fsync 后才动手。
 *   2. 计划（plan）是一串步骤，每步有 do 与 undo；每做完一步往意图文件追加一行 done。
 *   3. 计划里有一个提交点 commitAfter：做完第 commitAfter 步就追加 committed。
 *      提交点之前的步骤出错 / 崩溃 → 已做的步骤（含做到一半的那步）逆序 undo，结局是「什么都没变」；
 *      提交点之后剩下的是收尾（删旧文件、清缓存之类），出错只记下来，下次启动补完，结局是「全部生效」。
 *   4. 全部做完删掉意图文件。
 *
 * 对计划的要求：
 *   - recipe 是参数的纯函数：恢复时按日志里的参数重建同一份计划。要用的现状（旧路径、旧标题）在调用前解析好放进参数。
 *   - do 与 undo 都要幂等，且 undo 要能处理「这步其实没做 / 只做了一半」（崩溃点可能在步骤中间）。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface AtomicStep {
  name: string;
  do(): Promise<void>;
  /** 没有 undo 的步骤只能放在提交点之后（收尾） */
  undo?(): Promise<void>;
}

export interface AtomicPlan {
  steps: AtomicStep[];
  /**
   * 提交点：做完 steps[commitAfter] 即算生效。默认最后一步（全部步骤都可回滚）。
   * 它之后的步骤是收尾，必须幂等，失败了下次启动重做。
   */
  commitAfter?: number;
}

export type AtomicRecipe = (args: unknown) => AtomicPlan | Promise<AtomicPlan>;

export interface RecoveryOutcome {
  id: string;
  op: string;
  /** completed = 补完了收尾；rolledBack = 回滚了；failed = 这次也没处理成，文件留着下次再试；unknown = 没登记这个 op */
  result: 'completed' | 'rolledBack' | 'failed' | 'unknown';
  error?: string;
}

interface IntentHeader {
  id: string;
  op: string;
  args: unknown;
  at: number;
}

interface IntentState {
  header: IntentHeader;
  done: string[];
  committed: boolean;
}

/** 意图日志执行失败：rolledBack 表示已经回滚干净；false 表示回滚也失败，日志留着下次启动再回滚 */
export class AtomicError extends Error {
  constructor(
    message: string,
    readonly cause: unknown,
    readonly rolledBack: boolean,
  ) {
    super(message);
    this.name = 'AtomicError';
  }
}

export interface IntentLogOptions {
  /** 意图文件目录（数据目录下的 service/intents/） */
  dir: string;
  /** 记一笔（接诊断日志）；默认 console */
  log?: (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void;
}

export class IntentLog {
  private readonly recipes = new Map<string, AtomicRecipe>();
  private readonly dir: string;
  private readonly log: NonNullable<IntentLogOptions['log']>;

  constructor(opts: IntentLogOptions) {
    this.dir = opts.dir;
    this.log =
      opts.log ??
      ((level, message, data) => {
        (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[intent] ${message}`, data ?? '');
      });
  }

  /** 登记一个原子命令的计划构造器（启动时、恢复前登记全） */
  register(op: string, recipe: AtomicRecipe): void {
    if (this.recipes.has(op)) throw new Error(`意图日志：${op} 重复登记`);
    this.recipes.set(op, recipe);
  }

  /**
   * 原子地执行一个命令。成功返回；提交点前失败 → 回滚后抛 AtomicError(rolledBack = true)。
   * 提交点后收尾失败 → 照样返回成功（命令已生效），日志留着下次启动补完。
   */
  async run(op: string, args: unknown): Promise<void> {
    const recipe = this.recipes.get(op);
    if (!recipe) throw new Error(`意图日志：${op} 没有登记`);
    const plan = await recipe(args);
    const commitAfter = plan.commitAfter ?? plan.steps.length - 1;
    validatePlan(op, plan, commitAfter);
    const header: IntentHeader = { id: randomUUID(), op, args, at: Date.now() };
    const file = await this.begin(header);
    testCrashPoint();

    let i = 0;
    try {
      for (; i <= commitAfter; i++) {
        await plan.steps[i].do();
        await this.append(file, { done: plan.steps[i].name });
        testCrashPoint();
      }
      await this.append(file, { committed: true });
      testCrashPoint();
    } catch (e) {
      // 提交点前出错：已做的与做到一半的（第 i 步）逆序撤销
      const ok = await this.rollback(header, plan, i);
      if (ok) await this.finish(file);
      throw new AtomicError(
        ok ? `${op} 没做成，已回滚：${errText(e)}` : `${op} 没做成，回滚也失败了，下次启动再回滚：${errText(e)}`,
        e,
        ok,
      );
    }

    try {
      for (i = commitAfter + 1; i < plan.steps.length; i++) {
        await plan.steps[i].do();
        await this.append(file, { done: plan.steps[i].name });
        testCrashPoint();
      }
      await this.finish(file);
    } catch (e) {
      this.log('warn', `${op} 已生效，收尾「${plan.steps[i]?.name}」失败，下次启动补完`, { id: header.id, error: errText(e) });
    }
  }

  /** 启动时调一次：把上次没收尾的意图补完或回滚。返回每个意图的结局 */
  async recover(): Promise<RecoveryOutcome[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).filter((n) => n.endsWith('.intent'));
    } catch {
      return [];
    }
    names.sort();
    const out: RecoveryOutcome[] = [];
    for (const name of names) {
      const file = path.join(this.dir, name);
      const state = await readIntent(file);
      if (!state) {
        // 头一行都没写完就崩了：什么都还没做，直接删
        await fs.rm(file, { force: true });
        continue;
      }
      const { header } = state;
      const recipe = this.recipes.get(header.op);
      if (!recipe) {
        this.log('error', `恢复：不认识的原子命令 ${header.op}，意图文件留着`, { id: header.id });
        out.push({ id: header.id, op: header.op, result: 'unknown' });
        continue;
      }
      try {
        const plan = await recipe(header.args);
        const commitAfter = plan.commitAfter ?? plan.steps.length - 1;
        validatePlan(header.op, plan, commitAfter);
        if (state.committed) {
          // 已生效：把没做的收尾补上（做到一半的那步重做，do 是幂等的）
          for (let i = commitAfter + 1; i < plan.steps.length; i++) {
            if (state.done.includes(plan.steps[i].name)) continue;
            await plan.steps[i].do();
            await this.append(file, { done: plan.steps[i].name });
          }
          await this.finish(file);
          this.log('info', `恢复：${header.op} 补完收尾`, { id: header.id });
          out.push({ id: header.id, op: header.op, result: 'completed' });
        } else {
          // 没到提交点：回滚。done 里最后一步之后的那步可能做了一半，一起撤
          const reached = Math.min(state.done.length, commitAfter);
          const ok = await this.rollback(header, plan, reached);
          if (!ok) throw new Error('回滚失败');
          await this.finish(file);
          this.log('info', `恢复：${header.op} 已回滚`, { id: header.id });
          out.push({ id: header.id, op: header.op, result: 'rolledBack' });
        }
      } catch (e) {
        this.log('error', `恢复：${header.op} 处理失败，下次启动再试`, { id: header.id, error: errText(e) });
        out.push({ id: header.id, op: header.op, result: 'failed', error: errText(e) });
      }
    }
    return out;
  }

  /** 还没收尾的意图数（诊断用） */
  async pendingCount(): Promise<number> {
    try {
      return (await fs.readdir(this.dir)).filter((n) => n.endsWith('.intent')).length;
    } catch {
      return 0;
    }
  }

  /** 撤销 steps[0..last]（含 last：它可能做了一半），逆序；全部撤成返回 true */
  private async rollback(header: IntentHeader, plan: AtomicPlan, last: number): Promise<boolean> {
    let ok = true;
    for (let j = Math.min(last, plan.steps.length - 1); j >= 0; j--) {
      const step = plan.steps[j];
      try {
        await step.undo?.();
      } catch (e) {
        ok = false;
        this.log('error', `${header.op} 回滚「${step.name}」失败`, { id: header.id, error: errText(e) });
      }
    }
    return ok;
  }

  private async begin(header: IntentHeader): Promise<string> {
    await fs.mkdir(this.dir, { recursive: true });
    // 文件名带时间，恢复时按发起顺序处理
    const file = path.join(this.dir, `${String(header.at).padStart(15, '0')}-${header.id}.intent`);
    const tmp = `${file}.tmp`;
    const fh = await fs.open(tmp, 'w');
    try {
      await fh.writeFile(JSON.stringify(header) + '\n', 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await fs.rename(tmp, file);
    return file;
  }

  private async append(file: string, line: Record<string, unknown>): Promise<void> {
    const fh = await fs.open(file, 'a');
    try {
      await fh.writeFile(JSON.stringify(line) + '\n', 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
  }

  private async finish(file: string): Promise<void> {
    await fs.rm(file, { force: true });
  }
}

/**
 * 仅测试用的崩溃开关（杀进程测试，service/__tests__/crashRecovery.test.ts）：环境变量 READING_TEST_INTENT_KILL_AT=k 时，
 * 本进程里 run() 第 k 次落盘意图日志之后（0 = 刚写完意图头、还没动手；之后每做完一步、记下提交点各算一次）
 * 立刻 SIGKILL 自己——不跑 finally、不关库，和断电 / 被系统杀掉一样。没设这个变量时什么都不做。
 */
let journalWrites = -1;
function testCrashPoint(): void {
  const at = process.env.READING_TEST_INTENT_KILL_AT;
  if (at === undefined || at === '') return;
  journalWrites++;
  if (journalWrites === Number(at)) process.kill(process.pid, 'SIGKILL');
}

function validatePlan(op: string, plan: AtomicPlan, commitAfter: number): void {
  if (plan.steps.length === 0) throw new Error(`${op}：计划是空的`);
  if (commitAfter < 0 || commitAfter >= plan.steps.length) throw new Error(`${op}：提交点越界`);
  const names = new Set<string>();
  plan.steps.forEach((s, i) => {
    if (names.has(s.name)) throw new Error(`${op}：步骤名重复 ${s.name}`);
    names.add(s.name);
    if (i <= commitAfter && !s.undo) throw new Error(`${op}：提交点前的步骤「${s.name}」必须能撤销`);
  });
}

async function readIntent(file: string): Promise<IntentState | null> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
  const lines = text.split('\n').filter(Boolean);
  let header: IntentHeader;
  try {
    header = JSON.parse(lines[0] ?? '');
  } catch {
    return null;
  }
  if (!header || typeof header.op !== 'string') return null;
  const done: string[] = [];
  let committed = false;
  for (const l of lines.slice(1)) {
    try {
      const m = JSON.parse(l) as { done?: string; committed?: boolean };
      if (typeof m.done === 'string') done.push(m.done);
      if (m.committed) committed = true;
    } catch {
      // 最后一行写到一半就崩了：当它没写
    }
  }
  return { header, done, committed };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
