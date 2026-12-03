/**
 * assessmentBinding — 助手输入框里的「/单元测评」自动绑定到眼前这个单元（学习计划改版批 4）。
 *
 * 用户在学习计划的单元页或作答页上打「/单元测评 …」：从看得见的页面（聚焦的标签、同一视图的其它标签、宿主页）
 * 里找到第一个属于某份计划某个单元的页面，算出这段对话的结果去处（ResultBinding）和附带数据（AgentContext）。
 * 结果去处写进进度数据（progress-<计划> 或老结构 progress），和交付模块读的是同一份：
 *   - 话里说批改 / 在作答页上没说出题：grade → `grade-<单元>`
 *   - 否则出题：选了写笔记 → notes-prompts，其余 → quiz，都写 `quiz-<单元>`
 * 找不到单元（不在计划里、计划还没读到）返回 null，这条消息就按普通对话发，技能自己会问清楚。
 */
import { type AgentContext, AGENT_CONTEXT_LABEL_MAX } from '@reading/core/agent';
import type { ResultBinding, ResultKind } from '@reading/core/assessment';
import { pathInTopic, progressPage, unitOfPagePath, unitPagePath } from '@reading/core/planUnitPage';
import {
  LEGACY_PLAN_DATA, LEGACY_PROGRESS_DATA, PLAN_REGISTRY_DATA, parsePlanRegistry, planDataNames, planOfPage,
} from '@reading/core/wikiModuleSpec';
import i18n from '@/i18n';
import { visibleWikiRels } from '@/services/appContextService';
import { readTopicData } from '@/services/wiki/topicData';
import { useWikiStore } from '@/stores/wikiStore';

/** 斜杠技能「单元测评」的 id（packages/agent/.pi/skills/unit-assessment） */
export const UNIT_ASSESSMENT_SKILL = 'unit-assessment';

export interface AssessmentTarget {
  binding: ResultBinding;
  context: AgentContext;
}

interface UnitLike {
  id: string;
  title?: string;
  page?: string;
  goals?: unknown;
  materials?: unknown;
}

// i18n-exception: 认用户打的中文指令词，不是界面文案
const GRADE_RE = /批改|评分|打分|改一下|看看我的|grade|check my|review|mark/i;
// i18n-exception: 认用户打的中文指令词，不是界面文案
const QUIZ_RE = /出题|出\s*\d*\s*道|题目|再来|quiz|question/i;

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 进度里一个槽位的结果（done 才算）；没有为 undefined */
function resultOf(progress: Record<string, unknown>, key: string): unknown {
  const slot = progress[key];
  return isObject(slot) && slot.status === 'done' ? slot.result : undefined;
}

async function readObject(root: string, topic: string, name: string): Promise<Record<string, unknown> | null> {
  try {
    const value = await readTopicData(root, topic, name);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** 这次是批改还是出题 */
export function assessmentKind(text: string, role: 'unit' | 'sheet', choice: unknown): ResultKind {
  if (GRADE_RE.test(text) || (role === 'sheet' && !QUIZ_RE.test(text))) return 'grade';
  return isObject(choice) && choice.kind === 'notes' ? 'notes-prompts' : 'quiz';
}

function contextLabel(index: number, title: string | undefined): string {
  const label = (i18n.t as (k: string, o?: Record<string, unknown>) => string)('agent:assessment.contextLabel', {
    n: index + 1,
    title: title?.trim() || '',
  });
  const clean = label.replace(/[：:]\s*$/, '');
  return clean.length > AGENT_CONTEXT_LABEL_MAX ? `${clean.slice(0, AGENT_CONTEXT_LABEL_MAX - 1)}…` : clean;
}

/**
 * 按看得见的页面（相对 wiki 根，最要紧的在前）找单元，算出结果去处和附带数据。
 * text：技能词后面用户自己的话（判断批改还是出题）
 */
export async function resolveAssessmentTarget(root: string, rels: readonly string[], text: string): Promise<AssessmentTarget | null> {
  const registries = new Map<string, Record<string, unknown> | null>();
  for (const rel of rels) {
    const topic = rel.split('/')[0];
    if (!topic || topic === rel) continue;
    if (!registries.has(topic)) registries.set(topic, await readObject(root, topic, PLAN_REGISTRY_DATA));
    const entry = planOfPage(parsePlanRegistry(registries.get(topic)), rel, topic);
    const folder = entry?.folder ?? '';
    const names = entry ? planDataNames(entry.id) : { plan: LEGACY_PLAN_DATA, progress: LEGACY_PROGRESS_DATA };
    const plan = await readObject(root, topic, names.plan);
    const units = Array.isArray(plan?.units) ? (plan.units as UnitLike[]).filter(isObject) as UnitLike[] : [];
    if (!units.length) continue;
    const progress = (await readObject(root, topic, names.progress)) ?? {};
    const found = unitOfPagePath(units, rel, topic, folder, progress);
    if (!found) continue;

    const { unit, index, role } = found;
    const choice = progress[`choice-${unit.id}`];
    const kind = assessmentKind(text, role, choice);
    const key = kind === 'grade' ? `grade-${unit.id}` : `quiz-${unit.id}`;
    const wikiPath = (path: string | null) => (path ? `${topic}/${pathInTopic(folder, path)}` : null);
    const data: Record<string, unknown> = {
      unit: { number: index + 1, id: unit.id, title: unit.title ?? '', goals: unit.goals ?? [], materials: unit.materials ?? [] },
      unitPage: wikiPath(unitPagePath(unit, progress)),
      sheetPage: wikiPath(progressPage(progress, `sheet-${unit.id}`)),
      deliverable: isObject(choice) ? choice.kind ?? null : null,
      questions: resultOf(progress, `quiz-${unit.id}`) ?? null,
      answers: progress[`answers-${unit.id}`] ?? null,
      lastGrade: resultOf(progress, `grade-${unit.id}`) ?? null,
      submitAs: kind,
    };
    return {
      binding: { topic, data: names.progress, key, kind },
      context: { label: contextLabel(index, unit.title), data },
    };
  }
  return null;
}

/** 两个结果去处是不是同一个（同一段对话接着说，不用另开） */
export function sameBinding(a: ResultBinding | null, b: ResultBinding | null): boolean {
  return !!a && !!b && a.topic === b.topic && a.data === b.data && a.key === b.key && a.kind === b.kind;
}

/** 按 app 眼下看得见的页面找；没打开知识库、不在计划页上为 null */
export async function findAssessmentTarget(text: string): Promise<AssessmentTarget | null> {
  const root = useWikiStore.getState().root;
  const rels = visibleWikiRels();
  if (!root || !rels.length) return null;
  try {
    return await resolveAssessmentTarget(root, rels, text);
  } catch (e) {
    console.warn('[unit-assessment] could not find the unit:', e);
    return null;
  }
}
