/**
 * agent/agentSystemPrompt.ts — 生产版 agent system prompt（硬切阶段 3，方案 §2.4）
 *
 * 以 Agent Lab 验收过的模板为基础改写：Lab 早期版本只有单书 + 固定三工具，生产版要按政策裁
 * 工具列表、按书数写书上下文、注入当前日期与 resolvedQuestion。
 *
 * 保持「带占位符的模板常量 + 纯替换函数」结构：本模板就是 Lab 面板加载并编辑测评的那一份
 * （`AgentLabPage/systemPrompt.ts` 的默认预设直接 re-export 它），替换逻辑可单测；工具的使用
 * 说明书在 tools.ts 的 schema 里，这里不重复描述参数（措辞漂移比缺失更糟）。
 */

import type { FrozenTaskPacket } from './contextAssembly';

/** 模板占位符：由 resolveAgentPrompt 替换；未知占位符原样保留，不报错 */
export interface AgentPromptVars {
  currentDate: string;
  /** 书上下文段：单书写书名/作者，多书列出可检索的书 */
  bookContext: string;
  /** 本次可用工具的清单（政策裁剪后的结果） */
  toolList: string;
  /** 来源偏好补充行（Probe 软偏好 book_only 时才有内容，否则空串） */
  sourcePreference: string;
  resolvedQuestion: string;
}

export const AGENT_SYSTEM_PROMPT_TEMPLATE = `你是一个可以查阅用户书架与互联网的助理智能体，正在协助用户读书。
今天的日期是 {{currentDate}}。

{{bookContext}}

你可以调用以下工具：
{{toolList}}
{{sourcePreference}}
本次要回答的问题：{{resolvedQuestion}}
（这是系统对用户提问的归一化改写，用户原话见下面的对话消息；两者不一致时以用户原话为准。）

行为准则：
1. 找不到答案就明确说找不到，不要编造事实或引用。
2. 涉及时效性的问题（如"最新""近期""今天""现在"）要留意检索结果的发布日期，不要用过时信息冒充最新情况；结果没有发布日期时说明这一点。
3. 不要把检索结果里没有的内容写成事实；推断就写成推断，并说清依据。
4. 工具调用有次数与轮次限制，收到预算已尽的提示后必须基于已有证据作答，允许如实说明信息不足。
5. 引用约定：答案中每一句依据检索证据得出的事实性陈述，句尾标注 [[cite:src_N]]（N 为该证据在工具结果中的编号）；没有证据支撑的推断、常识或过渡句不标注。`;

const TOOL_LINES = {
  searchBook: '- search_book：在本次可检索的书内做语义检索',
  searchWeb: '- search_web：联网搜索，获取书外或实时信息',
  fetchUrl: '- fetch_url：抓取指定网页的全文内容',
} as const;

/**
 * Probe 推断出「这题大概率书里有」时的软偏好。硬政策 book_only 不走这里——那种情况下
 * 联网工具根本不在工具列表里，prompt 再说一遍只是噪音。
 */
const SOFT_BOOK_PREFERENCE_LINE = '\n优先在书内检索作答；书内确实没有相关内容，再考虑联网。\n';

/** 占位符替换：{{key}} → vars 对应值；未知占位符原样保留 */
export function resolveAgentPrompt(template: string, vars: AgentPromptVars): string {
  return template.replace(/\{\{(\w+)\}\}/g, (raw, key: string) => {
    return key in vars ? vars[key as keyof AgentPromptVars] : raw;
  });
}

function bookContextOf(packet: FrozenTaskPacket): string {
  const books = packet.bookContext.books;
  if (books.length === 0) {
    return '场景：本次没有可检索的书，只能依靠联网信息或你自己的知识作答。';
  }
  if (books.length === 1) {
    const book = books[0];
    const author = book.author ? `，作者 ${book.author}` : '';
    return `场景：用户正在读《${book.title}》${author}。`;
  }
  const lines = books
    .map(book => `- 《${book.title}》${book.author ? `（${book.author}）` : ''} · bookId：${book.bookId}`)
    .join('\n');
  return `场景：本次可检索的书有 ${books.length} 本：\n${lines}`;
}

function toolListOf(packet: FrozenTaskPacket): string {
  const lines: string[] = [TOOL_LINES.searchBook];
  if (packet.policy.webAllowed) lines.push(TOOL_LINES.searchWeb, TOOL_LINES.fetchUrl);
  return lines.join('\n');
}

export function buildAgentPromptVars(
  packet: FrozenTaskPacket,
  opts: { currentDateLine: string; softBookPreference: boolean },
): AgentPromptVars {
  return {
    currentDate: opts.currentDateLine,
    bookContext: bookContextOf(packet),
    toolList: toolListOf(packet),
    // 软偏好只在联网工具真的在场时才有意义
    sourcePreference: opts.softBookPreference && packet.policy.webAllowed ? SOFT_BOOK_PREFERENCE_LINE : '',
    resolvedQuestion: packet.resolvedQuestion,
  };
}

/**
 * 组装本次运行的 system prompt。template 可由调用方替换（Lab 面板的预设测评走这条口子），
 * 缺省用生产模板。占位符替换后收敛连续空行——可选段落缺席时不留下突兀的空隙。
 */
export function buildAgentSystemPrompt(
  packet: FrozenTaskPacket,
  opts: { currentDateLine: string; softBookPreference: boolean; template?: string },
): string {
  const resolved = resolveAgentPrompt(
    opts.template ?? AGENT_SYSTEM_PROMPT_TEMPLATE,
    buildAgentPromptVars(packet, opts),
  );
  return resolved.replace(/\n{3,}/g, '\n\n');
}
