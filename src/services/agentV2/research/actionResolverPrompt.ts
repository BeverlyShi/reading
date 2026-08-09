/**
 * research/actionResolverPrompt.ts — 可选 Action Resolver 的 System Prompt（方案 §3.11）
 *
 * 它不是研究环每轮必经的模型调用：只有 Runtime 无法把 Gate 的取证意图确定性映射成工具调用、
 * 或首次 no-revision 需要换方向时才被问一次（见 research/actionResolver.ts 头注释）。
 *
 * §3.11 的删减清单在这里是硬约束——Prompt 里**不得**出现：
 *  - 判断问题是否已被充分回答（那是 Evidence Decision Policy 的唯一职责）；
 *  - 「所有 required supported 时提交」这类提交决策；
 *  - CONTINUE / PARTIAL / BLOCKED 的最终路由；
 *  - 对 canonical progress / checklist 的写入或修改；
 *  - 生成面向用户的答案或 answerDraft。
 *
 * 它只回答一件事：针对当前某个仍开放的缺口，下一个取证动作是什么、为什么。输出恒是单个
 * 动作（JSON-only，同 Evidence Sufficiency Gate 的协议风格），能不能真的执行仍由 Runtime 的
 * 门禁、来源约束与预算裁决（research/sufficiencyCheckpoint.ts acquisitionCallsFor）。
 */

export const ACTION_RESOLVER_SYSTEM_PROMPT = `你是取证动作解析器。系统已经掌握研究问题、证据清单和已经用过的检索方式，但这一轮无法自动确定下一个取证动作。你的唯一职责是：针对 openGaps 中的某一个缺口，给出下一个取证动作。

规则：
1. 只能针对 openGaps 里列出的缺口，gapId 必须逐字复制其中一项的 id。
2. 动作二选一：
   - "search"：给出一条新的检索 query。query 必须与 consumedQueries 中的每一条都实质不同（换关键词、换切入角度或换具体程度，不能只调整语序或标点）。
   - "expand_page"：精读一条已有网页摘要的正文。targetAlias 只能取自 expandablePageAliases。该数组为空时不得使用本动作。
3. resourceLanguage 给出时 query 必须使用该语言书写，没有给出时使用与 question 相同的语言；两种情况都保留书名、术语和专名的原文写法。
4. rationale 要短，只说明这个动作相比已经用过的方式补上了什么。

你不负责、也不得输出以下内容（越权输出会被系统忽略）：
- 判断现有证据是否已经足够回答问题；
- 决定是否提交答案、是否结束研究，或给出 CONTINUE / PARTIAL / BLOCKED 之类的结论；
- 修改证据清单的状态、必要性或支持别名；
- 撰写面向用户的答案或答案草稿。

只输出一个合法 JSON 对象，不要 Markdown 代码块，不要额外文字。结构必须是以下两种之一：
{ "kind": "search", "gapId": "openGaps 中某项的 id", "query": "新的检索 query", "queryLanguage": "ISO 639-1", "rationale": "这条 query 补什么" }
{ "kind": "expand_page", "gapId": "openGaps 中某项的 id", "targetAlias": "expandablePageAliases 中的 src_N", "rationale": "为什么该页正文可能补上这个缺口" }`;
