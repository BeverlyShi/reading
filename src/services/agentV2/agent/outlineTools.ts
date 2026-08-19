/**
 * agent/outlineTools.ts — 大纲两件工具的执行体（大纲 2.0 · 阶段 3a）
 *
 * 从 toolRuntime 的 switch 里分出来的两段：读大纲、提交变更计划。它们与检索类工具不同——
 * 不登记证据、不占检索预算，一个读画布库、一个调 ChangeSet 执行器，塞进已经 660 行的执行器
 * 只会让那份文件的主线（执行 → 登记 → 说清楚）淹在大纲协议里。
 *
 * 出参一律是「给模型看的文本」：结构化部分用紧凑 JSON（模型要照着抄 id 与版本号），
 * 前后各一句中文说清这是什么、下一步该怎么办。**绝不抛错**——工具失败是模型该读到并
 * 自行调整的事实，不是运行时故障（同 toolRuntime 的纪律）。
 */

import type {
  ChangePlanResult,
} from '../../canvas/changeSetExecutor';
import { buildOutlineChangeCard } from '../../canvas/changeCard';
import type { CanvasChangePlan, CanvasChangePlanOperation } from '../../canvas/changePlan';
import { OP_LABEL_CN } from '../../canvas/changePlan';
import type { OutlineNodeDetail, OutlineSkeleton } from '../../canvas/outlineRead';
import type { WriteArticleReceipt } from '../../articleDraftService';
import { READ_OUTLINE_MAX_NODES } from './tools';
import type { ToolExecOutcome } from './types';

/**
 * 大纲工具的执行依赖：读两档大纲 + 提交计划 + 取本会话消息 id 全集（验真用），
 * 外加把大纲写成文章的执行器（write_article）。
 */
export interface OutlineToolDeps {
  loadOutlineSkeleton?: (topicId: string) => Promise<OutlineSkeleton>;
  loadOutlineNodeDetails?: (topicId: string, nodeIds: string[]) => Promise<OutlineNodeDetail[]>;
  submitChangePlan?: (input: {
    plan: CanvasChangePlan;
    sessionMessageIds: string[];
    taskId?: string | null;
  }) => Promise<ChangePlanResult>;
  /** 本会话的消息 id 全集（sourceMessageIds 验真的取值域），同 read_conversation 的数据源 */
  loadSessionMessageIds?: (conversationId: string) => Promise<string[]>;
  /**
   * 把范围内的大纲写成文章并落到画布（write_article 的执行器）。可选：没接线时工具如实说
   * 本次不能生成文章，不抛错（同其余几件的口径）。
   */
  writeArticle?: (input: {
    topicId: string; islandId?: string; instruction?: string;
  }) => Promise<WriteArticleReceipt>;
}

export interface OutlineToolContext {
  /** 本轮的目标研究主题；没有即两件工具都不该下发（policy.outlineAllowed） */
  topicId?: string;
  conversationId?: string;
  taskId?: string;
}

function textOutcome(text: string): ToolExecOutcome {
  return { toolMessageContent: text, evidence: [] };
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).map(item => item.trim()).filter(Boolean);
}

/**
 * 主题 id 校验：模型给的必须与本轮冻结的目标主题一致。
 *
 * 不采信模型自报的 topicId（PRD 5.1「执行大纲写操作必须明确目标研究主题」）：会话的目标主题
 * 由入口冻结，模型抄错一个字就会写进别人的大纲——而那是一次真实写入，事后只能靠撤销收拾。
 */
function checkTopic(args: Record<string, unknown>, ctx: OutlineToolContext): string | null {
  const given = asString(args.topicId).trim();
  if (!ctx.topicId) {
    return 'outline_unavailable：本次会话没有目标研究主题（用户不在某个研究主题里），'
      + '不能读大纲、也不能写大纲。请告诉用户先打开一个研究主题，不要重复尝试。';
  }
  if (given && given !== ctx.topicId) {
    return `topic_mismatch：topicId「${given}」不是本轮的目标研究主题（本轮是 ${ctx.topicId}）。`
      + '主题 id 必须原样抄自系统给出的那一个，请改用它重试。';
  }
  return null;
}

// ── read_outline ───────────────────────────────────────────────────────────────

/**
 * 读大纲。缺省骨架档，带 nodeIds 即详情档（上限 READ_OUTLINE_MAX_NODES，超出只取前几个并明说）。
 * 不登记证据、不占检索预算：它读的是用户自己的大纲，不是取材。
 */
export async function runReadOutline(
  args: Record<string, unknown>,
  ctx: OutlineToolContext,
  deps: OutlineToolDeps,
): Promise<ToolExecOutcome> {
  const denied = checkTopic(args, ctx);
  if (denied) return textOutcome(denied);
  const topicId = ctx.topicId!;
  if (!deps.loadOutlineSkeleton || !deps.loadOutlineNodeDetails) {
    return textOutcome(
      'outline_unavailable：本次运行读不到大纲（未接入大纲读取）。不要重复尝试，'
      + '请如实告诉用户这次没法读大纲。',
    );
  }

  const requested = stringList(args.nodeIds);
  if (requested.length === 0) {
    const skeleton = await deps.loadOutlineSkeleton(topicId);
    const empty = skeleton.chapters.length === 0 && skeleton.inbox.length === 0;
    const head = empty
      ? `本主题的大纲还是空的（outlineVersion=${skeleton.outlineVersion}）：本次全部内容都走新建，`
        + '至少要先建一个章节。'
      : `大纲骨架（outlineVersion=${skeleton.outlineVersion}，提交计划时把它抄进 basedOnVersion）。`
        + 'materials / relations 是条数，不是正文；确有必要再用 nodeIds 展开详情。';
    return textOutcome(`${head}\n${JSON.stringify(skeleton)}`);
  }

  const nodeIds = requested.slice(0, READ_OUTLINE_MAX_NODES);
  const overflow = requested.length - nodeIds.length;
  const details = await deps.loadOutlineNodeDetails(topicId, nodeIds);
  if (details.length === 0) {
    return textOutcome(
      `这几个节点 id 在本主题的大纲里都不存在：${nodeIds.join('、')}。`
      + 'id 必须原样抄自 read_outline 的骨架结果，请重新读骨架再取。',
    );
  }
  const missing = nodeIds.filter(id => !details.some(detail => detail.id === id));
  const notes = [
    missing.length > 0 ? `以下 id 不存在、未返回：${missing.join('、')}。` : '',
    overflow > 0
      ? `本次只展开了前 ${READ_OUTLINE_MAX_NODES} 个（一次最多这么多），其余 ${overflow} 个没读。`
      : '',
  ].filter(Boolean).join('');
  return textOutcome(
    `大纲节点详情（${details.length} 个）。${notes}\n${JSON.stringify(details)}`,
  );
}

// ── submit_canvas_change_plan ─────────────────────────────────────────────────

/** 模型给的 operations → 协议形状。只做形状归一，合法性交给校验器（整批驳回、原因给模型看）。 */
function operationsOf(raw: unknown): CanvasChangePlanOperation[] {
  if (!Array.isArray(raw)) return [];
  const out: CanvasChangePlanOperation[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const content = typeof record.content === 'object' && record.content !== null
      ? record.content as CanvasChangePlanOperation['content']
      : undefined;
    out.push({
      op: asString(record.op).trim() as CanvasChangePlanOperation['op'],
      ...(asString(record.targetId).trim() ? { targetId: asString(record.targetId).trim() } : {}),
      ...(asString(record.ref).trim() ? { ref: asString(record.ref).trim() } : {}),
      ...(asString(record.parentRef).trim() ? { parentRef: asString(record.parentRef).trim() } : {}),
      ...(content ? { content } : {}),
      reason: asString(record.reason).trim(),
    });
  }
  return out;
}

/** 一条操作结局 → 给模型看的一行。 */
function outcomeLine(item: ChangePlanResult['executed'][number]): string {
  const label = OP_LABEL_CN[item.op] ?? item.op;
  const id = item.createdId ?? item.targetId ?? '';
  return `- ${label}${id ? `（${id}）` : ''}：${item.reason}${item.riskNote ? `｜${item.riskNote}` : ''}`;
}

/**
 * 回执文案。四种结局各有各的下一步，绝不含糊——「待确认」被说成「已写入」是用户看得见的谎，
 * 「驳回」被说成「已提交」会让模型停在那里不再修正。
 */
export function changePlanReceipt(result: ChangePlanResult): string {
  const lines: string[] = [];
  lines.push(`变更计划回执（planId=${result.planId}，状态=${result.status}，大纲版本=${result.outlineVersion}）`);
  if (result.duplicate) {
    lines.push('这份计划之前已经提交过：系统返回的是它当时的结果，没有重复写入（同一份计划的指纹相同）。');
  }
  lines.push(`summary：${result.summary}`);
  if (result.executed.length > 0) {
    lines.push(`已直接写入 ${result.executed.length} 项：`, ...result.executed.map(outcomeLine));
  }
  if (result.pending.length > 0) {
    lines.push(`转为等用户确认 ${result.pending.length} 项：`, ...result.pending.map(outcomeLine));
  }
  if (result.rejected.length > 0) {
    lines.push(
      `被驳回 ${result.rejected.length} 处：`,
      ...result.rejected.map(item => `- [${item.code}] ${item.message}`),
    );
  }
  if (result.status === 'awaiting_confirm') {
    lines.push(
      '这批改动属于高风险，系统已经**记录下来等用户确认**，还没有写进大纲。'
      + '照上面的清单向用户说明有哪几项要他确认即可——不要重新提交，也不要说成已经改好了。',
    );
  } else if (result.status === 'rejected') {
    lines.push(
      '本次没有写入任何内容。按上面每一条原因修正后，把**整份**计划重新提交一次'
      + '（版本过期就先重读大纲，拿到新的 outlineVersion 再提）。',
    );
  } else {
    lines.push('照 summary 向用户汇报本次改了什么即可，不要自己另算数字，也不要重复提交。');
  }
  return lines.join('\n');
}

/**
 * 提交变更计划：把模型给的表格归一成协议形状，交给执行器校验 → 重算风险 → 写入 / 转待确认。
 * 回执原样透传（executed / pending / rejected / summary / outlineVersion / duplicate）。
 */
export async function runSubmitChangePlan(
  args: Record<string, unknown>,
  ctx: OutlineToolContext,
  deps: OutlineToolDeps,
): Promise<ToolExecOutcome> {
  const denied = checkTopic(args, ctx);
  if (denied) return textOutcome(denied);
  const topicId = ctx.topicId!;
  if (!deps.submitChangePlan) {
    return textOutcome(
      'outline_unavailable：本次运行不能写大纲（未接入变更执行器）。不要重复尝试，'
      + '请如实告诉用户这次没能写进大纲。',
    );
  }

  const basedOnVersion = typeof args.basedOnVersion === 'number'
    ? args.basedOnVersion
    : Number(asString(args.basedOnVersion).trim());
  if (!Number.isFinite(basedOnVersion)) {
    return textOutcome(
      '缺少 basedOnVersion（或不是数字），未提交。它是 read_outline 返回的 outlineVersion，'
      + '先读一次大纲再把那个数字原样填进来。',
    );
  }
  const operations = operationsOf(args.operations);
  if (operations.length === 0) {
    return textOutcome(
      '计划里没有任何操作，未提交。不需要改动大纲时不要调用这个工具；'
      + '要改就把本次全部操作一次性写进 operations。',
    );
  }

  const plan: CanvasChangePlan = {
    topicId,
    basedOnVersion,
    sourceMessageIds: stringList(args.sourceMessageIds),
    operations,
  };
  // 消息归属由系统验真（PRD 13.3）：取值域是本会话的消息 id 全集，取不到就交空集合——
  // 校验器会把每条 sourceMessageId 报成「不属于本会话」，好过在这里放行一份来路不明的范围
  const sessionMessageIds = ctx.conversationId && deps.loadSessionMessageIds
    ? await deps.loadSessionMessageIds(ctx.conversationId)
    : [];
  const result = await deps.submitChangePlan({
    plan,
    sessionMessageIds,
    ...(ctx.taskId ? { taskId: ctx.taskId } : {}),
  });
  const card = buildOutlineChangeCard(plan, result, await skeletonForCard(topicId, deps));
  return {
    ...textOutcome(changePlanReceipt(result)),
    ...(card ? { outlineChange: card } : {}),
  };
}

// ── write_article ─────────────────────────────────────────────────────────────

/**
 * 把大纲写成文章。范围由 islandId 定（不传即整纲），主题恒取本轮冻结的那一个——
 * schema 里压根没有 topicId 旋钮（见 tools.ts writeArticleTool）。
 *
 * 执行器不向上抛错，四种结局各自翻成一句给模型看的话：说清发生了什么、下一步该做什么、
 * 以及**不要把文章内容复述进对话**（长文进对话就等于白省了这条委托链）。
 */
export async function runWriteArticle(
  args: Record<string, unknown>,
  ctx: OutlineToolContext,
  deps: OutlineToolDeps,
): Promise<ToolExecOutcome> {
  const denied = checkTopic(args, ctx);
  if (denied) return textOutcome(denied);
  const topicId = ctx.topicId!;
  if (!deps.writeArticle) {
    return textOutcome(
      'outline_unavailable：本次运行不能生成文章（未接入写作执行器）。不要重复尝试，'
      + '请如实告诉用户这次没法生成文章。',
    );
  }

  const islandId = asString(args.islandId).trim();
  const instruction = asString(args.instruction).trim();
  const receipt = await deps.writeArticle({
    topicId,
    ...(islandId ? { islandId } : {}),
    ...(instruction ? { instruction } : {}),
  });

  switch (receipt.status) {
    case 'empty_scope':
      return textOutcome(
        `这个范围里还没有观点，没有生成文章（范围：${receipt.scopeLabel}）。`
        + '可能是 islandId 抄错了（重新读一次大纲骨架核对），也可能是这一章确实还没有内容——'
        + '向用户如实说明，不要凭空写一篇。',
      );
    case 'aborted':
      return textOutcome(
        `用户中途停止了生成（范围：${receipt.scopeLabel}，已写出约 ${receipt.chars} 字）。`
        + '已写出的部分保留在画布的文章节点上，如实告知即可，不要自动重来一次。',
      );
    case 'error':
      return textOutcome(
        `生成文章失败（范围：${receipt.scopeLabel}）：${receipt.errorMessage ?? '未知原因'}。`
        + '把这个情况如实告诉用户，不要立即原样重试。',
      );
    default:
      return textOutcome(
        `文章已生成并落到画布（范围：${receipt.scopeLabel}，约 ${receipt.chars} 字）。`
        + '画布上出现了产出物节点，用户点开即可阅读；同一范围再次生成会覆盖更新。'
        + '向用户简短确认即可，不要复述文章内容。',
      );
  }
}

/**
 * 结果卡要的那份大纲骨架。读失败就算了——卡片会退化成「只报操作类型不报对象」，
 * 但回执必须照常返回：写入已经发生，为了一张卡把工具报成失败是本末倒置。
 */
async function skeletonForCard(
  topicId: string, deps: OutlineToolDeps,
): Promise<Awaited<ReturnType<NonNullable<OutlineToolDeps['loadOutlineSkeleton']>>> | null> {
  if (!deps.loadOutlineSkeleton) return null;
  try {
    return await deps.loadOutlineSkeleton(topicId);
  } catch (e) {
    console.warn('[outline] 结果卡读取大纲骨架失败:', e);
    return null;
  }
}
