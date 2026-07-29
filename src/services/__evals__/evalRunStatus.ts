/**
 * 投资覆盖评测——运行状态总线（dev-only）。
 *
 * 两个消费者：
 *  1. EvalPanel（components/dev/EvalPanel.tsx）经 useSyncExternalStore 订阅，实时渲染进度；
 *  2. `run-status.json`（AppData/dev-logs/investment-coverage-evals/）——每次状态变更后
 *     fire-and-forget 覆写，供外部工具（Claude 会话）tail 到"正在跑哪题/跑到第几题"。
 *     每题的完整结果仍以 investmentCoverageFileSink 增量写的 run 文件为准，本文件只管轻量进度。
 *
 * 与 runner 的依赖方向：runner 写入本 store；本模块对 runner 仅有 type-only 依赖，无运行时环。
 */
import { isTauri } from '../env';
import type { InvestmentAgentVersion } from './runInvestmentCoverageEvals';

export type EvalRowStatus =
  | 'pending'
  | 'running'
  | 'ok'
  | 'skipped'
  | 'answer_error'
  | 'judge_error';

export interface EvalQuestionRow {
  id: string;
  /** sourceMode·operation·trap（trap 缺省为"正常"） */
  testPoint: string;
  status: EvalRowStatus;
  score?: number;
  passed?: boolean;
  elapsedMs?: number;
  exitStatus?: string;
  error?: string;
  startedAt?: string;
}

export interface EvalRunStatus {
  state: 'idle' | 'running' | 'done' | 'error';
  runId?: string;
  agent?: InvestmentAgentVersion;
  /** 题目来源：内置 TS 覆盖集，还是 AppData 里的 override JSON */
  questionSource?: 'builtin' | 'override';
  startedAt?: string;
  finishedAt?: string;
  rows: EvalQuestionRow[];
  reportPath?: string;
  error?: string;
}

export const EVAL_RUN_STATUS_FILE = 'dev-logs/investment-coverage-evals/run-status.json';

let status: EvalRunStatus = { state: 'idle', rows: [] };
const listeners = new Set<() => void>();

export function getEvalRunStatus(): EvalRunStatus {
  return status;
}

export function subscribeEvalRunStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 整体替换或按 mutator 派生新状态；通知订阅者并异步落盘。 */
export function updateEvalRunStatus(next: EvalRunStatus | ((prev: EvalRunStatus) => EvalRunStatus)): void {
  status = typeof next === 'function' ? next(status) : next;
  for (const listener of listeners) listener();
  void writeStatusFile(status);
}

export function patchEvalRunRow(id: string, patch: Partial<EvalQuestionRow>): void {
  updateEvalRunStatus(prev => ({
    ...prev,
    rows: prev.rows.map(row => (row.id === id ? { ...row, ...patch } : row)),
  }));
}

async function writeStatusFile(data: EvalRunStatus): Promise<void> {
  if (!import.meta.env.DEV || !isTauri()) return;
  try {
    const { mkdir, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
    await mkdir('dev-logs/investment-coverage-evals', {
      baseDir: BaseDirectory.AppData,
      recursive: true,
    }).catch(() => {});
    await writeTextFile(
      EVAL_RUN_STATUS_FILE,
      JSON.stringify({ ...data, updatedAt: new Date().toISOString() }, null, 2),
      { baseDir: BaseDirectory.AppData, create: true },
    );
  } catch {
    // 状态文件只是旁路观测，写失败不打扰评测本体。
  }
}
