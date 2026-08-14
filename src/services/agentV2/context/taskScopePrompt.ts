/**
 * context/taskScopePrompt.ts — 范围解析的模型侧（方案 §4.3）
 *
 * 只做一件事：把「问题 + 冻结环境 + 指代索引 + 近期原文 + 可选书目/主题」拼成 payload，
 * 调一次 JSON 模式的小模型，拿回一份**未验真的建议**。验真、降级、沙箱推导全在
 * taskScopeResolver.ts——那边是纯逻辑，这边是唯一会打网络的一半。
 *
 * 口径沿用摘要链（summary/summarizer.ts）：flash 档 + thinking:false + responseFormat:'json'
 * + temperature:0 + parseJsonLoose（模型爱包 ``` 围栏，纯格式瑕疵不该让整轮解析失败）。
 *
 * 结构不合法一律抛：抛出去由 resolver 的降级兜住（放开全书架），这里不做局部修补——
 * 半份能用的建议比没有建议更危险，它会把范围定歪且看不出来。
 */

import { chatComplete } from '../../llm/llmClient';
import type { LlmMessage } from '../../llm/types';
import { parseJsonLoose } from '../../jsonParse';
import { withLlmTrace } from '../traceLlm';
import { LIBRARY_LIST_LIMIT } from '../agent/agentSystemPrompt';
import { clampText, TOKEN_BUDGET } from '../tokens';
import type { ScopeSuggestion, TaskScopeResolverInput } from './taskScopeResolver';

/** 近期原文只看最后几轮：范围指代（「刚才那本」）的指向不会藏在更早的地方，更早的靠 referents */
const RECENT_TURNS_FOR_SCOPE = 4;

const INSTRUCTION = `你在为一次读书助理的提问判定「这一轮该在哪些资料里检索」。只输出严格 JSON，不要解释。
输出字段：
- mode: "explicit" | "current_environment" | "library"
  - explicit：用户在问题里点了名（书名、主题名，或「刚才那本」这类能唯一落到具体对象的对话指代）
  - current_environment：用的是环境指代（「这本书」「这个主题」「这些文章」），指向下面的「当前环境」
  - library：问题里没有任何范围指代，或问的是书外/实时信息
- topicIds: [string]，bookIds: [string]
  只在 mode="explicit" 时填，且只能填下面清单里出现过的 id，禁止编造；
  mode 为另外两种时一律给空数组（范围由代码从冻结环境或全书架推导）。
- ambiguous: boolean，指代存在但无法唯一消解（如「前面那两本」看不出是哪两本）时为 true
- reason: string，一句话说明依据（20 字以内）`;

/** 清单条目：`id | 展示名`。id 是模型唯一能照抄的东西，展示名只用来对上问题里的说法 */
function listLines(items: readonly { id: string; name: string }[], limit: number): string {
  const shown = items.slice(0, limit);
  const rest = items.length - shown.length;
  const lines = shown.map(item => `${item.id} | ${item.name}`).join('\n');
  return rest > 0 ? `${lines}\n（另有 ${rest} 项未列出）` : lines;
}

/** 冻结环境的展示名：措辞与 agentSystemPrompt 的环境段同义，这里只要一行 */
function environmentLine(input: TaskScopeResolverInput): string {
  const topic = input.focus?.currentTopic?.label;
  if (topic) return `主题工作台 · 当前主题《${topic}》`;
  const book = input.focus?.currentBook?.label;
  if (book) {
    const chapter = input.focus?.currentChapter?.label;
    return `阅读器 · 当前在读 ${book}${chapter ? ` · ${chapter}` : ''}`;
  }
  return '书架页（没有正在读的书或主题）';
}

export function buildScopePrompt(input: TaskScopeResolverInput): string {
  const referents = input.referents
    .map(referent => `${referent.expression} → ${referent.label}（${referent.targetRef}）`)
    .join('\n');
  const turns = input.recentTurns
    .slice(-RECENT_TURNS_FOR_SCOPE)
    // 单条按摘要链同一把尺子截断：判断指代只需要认出在说哪本书，不需要读完整轮
    .map(turn => `${turn.role}: ${clampText(turn.content, TOKEN_BUDGET.summaryTurnMax).text}`)
    .join('\n');
  return [
    INSTRUCTION,
    '',
    `当前环境：${environmentLine(input)}`,
    referents ? `指代索引（对话里出现过的代词 → 对象）：\n${referents}` : '指代索引：无',
    turns ? `近期对话：\n${turns}` : '近期对话：无',
    `可选主题（id | 名称）：\n${listLines(
      input.library.topics.map(topic => ({ id: topic.id, name: topic.name })),
      LIBRARY_LIST_LIMIT,
    ) || '无'}`,
    `可选书（id | 书名）：\n${listLines(
      input.library.books.map(book => ({ id: book.id, name: book.title })),
      LIBRARY_LIST_LIMIT,
    ) || '无'}`,
    '',
    `当前问题：${input.question}`,
  ].join('\n');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/**
 * 模型输出 → ScopeSuggestion。缺 ambiguous / reason 时按「不歧义 / 空理由」补齐：这两位是
 * 附注，缺了不影响范围本身；mode 与两个 id 数组是范围的全部内容，任一不对就整份作废。
 */
export function parseScopeSuggestion(raw: unknown): ScopeSuggestion {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('范围解析输出不是 JSON 对象');
  }
  const value = raw as Record<string, unknown>;
  const mode = value.mode;
  if (mode !== 'explicit' && mode !== 'current_environment' && mode !== 'library') {
    throw new Error(`范围解析输出的 mode 非法：${String(mode)}`);
  }
  const topicIds = value.topicIds ?? [];
  const bookIds = value.bookIds ?? [];
  if (!isStringArray(topicIds) || !isStringArray(bookIds)) {
    throw new Error('范围解析输出的 topicIds / bookIds 不是字符串数组');
  }
  return {
    mode,
    topicIds,
    bookIds,
    ambiguous: value.ambiguous === true,
    reason: typeof value.reason === 'string' ? value.reason : '',
  };
}

/** 生产用的建议器：注入进 resolveTaskScope 的 deps.suggest */
export async function suggestTaskScope(input: TaskScopeResolverInput): Promise<ScopeSuggestion> {
  const messages: LlmMessage[] = [{ role: 'user', content: buildScopePrompt(input) }];
  const result = await withLlmTrace('范围解析', messages, () => chatComplete(
    'agentScope',
    messages,
    { thinking: false, responseFormat: 'json', temperature: 0 },
  ));
  return parseScopeSuggestion(parseJsonLoose<unknown>(result.content));
}
