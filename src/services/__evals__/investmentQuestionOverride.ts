/**
 * 投资覆盖评测——题目 override 加载（dev-only）。
 *
 * 动机：题目集硬编码在 investmentCoverageEvalSet.ts，评测运行中改 src 会触发 HMR 打断跑批
 * （见 BEV-360 复盘）。把"换题"挪到 AppData 下的 JSON：外部工具改文件、面板点重载即生效，
 * 不碰源码、不触发 HMR、不需要重启 app。
 *
 * 语义：override 文件存在且合法 → 完整替换内置集（不做合并）；不存在 → 用内置集；
 * 存在但非法 → 抛错（宁可让面板红出来，也不静默退回内置集跑错题）。
 */
import { isTauri } from '../env';
import {
  INVESTMENT_COVERAGE_SET,
  INVESTMENT_TOPIC_NAME,
  type InvestmentCognitiveOperation,
  type InvestmentCoverageQuestion,
  type InvestmentSourceMode,
  type InvestmentTrap,
} from './investmentCoverageEvalSet';

export const QUESTION_OVERRIDE_FILE = 'dev-logs/investment-coverage-evals/question-set.override.json';
// BEV-368：主题切换指针——写主题时把 topicName 写进这个单独文件，不改 override 的裸数组格式。
export const ACTIVE_TOPIC_FILE = 'dev-logs/investment-coverage-evals/active-topic.json';

const SOURCE_MODES: InvestmentSourceMode[] = ['单书', '跨书', '书网混合', '纯联网'];
const OPERATIONS: InvestmentCognitiveOperation[] = [
  '事实定位', '概括归纳', '多跳推理', '比较对照', '论证评估', '综合建构',
];
const TRAPS: InvestmentTrap[] = ['无答案', '来源矛盾', '错误前提', '强干扰', '时效失效', '概念假同义'];

export interface ActiveQuestionSet {
  source: 'builtin' | 'override';
  questions: InvestmentCoverageQuestion[];
  topicName: string;
}

function assertQuestion(raw: unknown, index: number): InvestmentCoverageQuestion {
  const at = `override 第 ${index + 1} 项`;
  if (typeof raw !== 'object' || raw === null) throw new Error(`${at}不是对象`);
  const q = raw as Record<string, unknown>;
  for (const key of ['id', 'question', 'gradingFocus'] as const) {
    if (typeof q[key] !== 'string' || !(q[key] as string).trim()) {
      throw new Error(`${at}缺少字符串字段 ${key}`);
    }
  }
  if (!SOURCE_MODES.includes(q.sourceMode as InvestmentSourceMode)) {
    throw new Error(`${at} sourceMode 非法（可选：${SOURCE_MODES.join('/')}）`);
  }
  if (!OPERATIONS.includes(q.operation as InvestmentCognitiveOperation)) {
    throw new Error(`${at} operation 非法（可选：${OPERATIONS.join('/')}）`);
  }
  if (q.trap !== undefined && !TRAPS.includes(q.trap as InvestmentTrap)) {
    throw new Error(`${at} trap 非法（可选：${TRAPS.join('/')}）`);
  }
  for (const key of ['trapCheck', 'focusTitle'] as const) {
    if (q[key] !== undefined && typeof q[key] !== 'string') throw new Error(`${at} ${key} 须为字符串`);
  }
  if (q.needsWeb !== undefined && typeof q.needsWeb !== 'boolean') {
    throw new Error(`${at} needsWeb 须为布尔`);
  }
  return q as unknown as InvestmentCoverageQuestion;
}

/**
 * 主题指针（active-topic.json）解析：缺失/非法 JSON/topicName 非法字符串 → 回退内置主题名。
 * 与题目 override 不同，主题名解析失败不抛错——切主题动作已经在写这个文件时校验过。
 */
async function resolveActiveTopicName(): Promise<string> {
  const { exists, readTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
  const present = await exists(ACTIVE_TOPIC_FILE, { baseDir: BaseDirectory.AppData }).catch(() => false);
  if (!present) return INVESTMENT_TOPIC_NAME;
  try {
    const text = await readTextFile(ACTIVE_TOPIC_FILE, { baseDir: BaseDirectory.AppData });
    const parsed = JSON.parse(text) as { topicName?: unknown };
    if (typeof parsed.topicName === 'string' && parsed.topicName.trim()) return parsed.topicName;
  } catch {
    // 非法 JSON 或读取失败，回退内置主题名。
  }
  return INVESTMENT_TOPIC_NAME;
}

/**
 * 解析当前生效的题目集。override 文件缺失 → 内置集；解析/校验失败 → 抛错。
 * 题目集与主题名同源：override 存在时才会去读 active-topic.json（否则题集是内置集，
 * 主题名也回退内置主题）。
 */
export async function resolveActiveQuestionSet(): Promise<ActiveQuestionSet> {
  const builtin: ActiveQuestionSet = {
    source: 'builtin',
    questions: INVESTMENT_COVERAGE_SET,
    topicName: INVESTMENT_TOPIC_NAME,
  };
  if (!import.meta.env.DEV || !isTauri()) return builtin;

  const { exists, readTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
  const present = await exists(QUESTION_OVERRIDE_FILE, { baseDir: BaseDirectory.AppData }).catch(() => false);
  if (!present) return builtin;

  const text = await readTextFile(QUESTION_OVERRIDE_FILE, { baseDir: BaseDirectory.AppData });
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`题目 override 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('题目 override 须为非空数组');
  const questions = parsed.map(assertQuestion);
  const ids = new Set(questions.map(q => q.id));
  if (ids.size !== questions.length) throw new Error('题目 override 存在重复 id');
  const topicName = await resolveActiveTopicName();
  return { source: 'override', questions, topicName };
}

/**
 * 把内置题目集导出为 override 模板（已存在则不覆盖）。返回是否新写入。
 */
export async function exportQuestionOverrideTemplate(): Promise<boolean> {
  if (!import.meta.env.DEV || !isTauri()) return false;
  const { exists, mkdir, writeTextFile, BaseDirectory } = await import('@tauri-apps/plugin-fs');
  const present = await exists(QUESTION_OVERRIDE_FILE, { baseDir: BaseDirectory.AppData }).catch(() => false);
  if (present) return false;
  await mkdir('dev-logs/investment-coverage-evals', {
    baseDir: BaseDirectory.AppData,
    recursive: true,
  }).catch(() => {});
  await writeTextFile(QUESTION_OVERRIDE_FILE, JSON.stringify(INVESTMENT_COVERAGE_SET, null, 2), {
    baseDir: BaseDirectory.AppData,
    create: true,
  });
  return true;
}
