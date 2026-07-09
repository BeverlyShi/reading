/**
 * structSpikeProtocol.ts — BEV-319 结构化状态输出 spike 的数据协议
 *
 * 定义：
 *  - 研究状态 JSON schema（两通道共用）
 *  - 10 题通用题库（带形态标签）
 *  - 系统 prompt（两版：通道 A=正文 JSON；通道 B=工具调用）
 *  - 工具定义（通道 B 的 update_research_state）
 */

// ──────────────────────────────────────────────────────────────────
// 研究状态 JSON schema
// ──────────────────────────────────────────────────────────────────

export interface SpikeQuestion {
  id: string;
  status: '待检索' | '部分支撑' | '已支撑' | '书中无覆盖';
  text: string;
  /** 支持该问题的证据编号列表（E1, E2, ...） */
  evidence: string[];
}

export interface SpikeEvidence {
  id: string;
  source_para: number; // [段落 N] 的 N
  quote: string; // 逐字复制自段落（禁止改写/概括）
  supports: string[]; // 支持的问题 id 列表
}

export interface SpikeThought {
  reconcile: string; // 前轮与本轮发现的 reconcile/一致性
  gap: string; // 尚存的 gap/未回答的问题
  action: string; // 本轮动作/下一步计划
}

export interface SpikeState {
  thought: SpikeThought;
  questions: SpikeQuestion[];
  new_evidence: SpikeEvidence[];
  done: boolean;
}

// ──────────────────────────────────────────────────────────────────
// 题库（10 题）
// ──────────────────────────────────────────────────────────────────

export type QuestionShape = 'single' | 'multi' | 'chain' | 'none' | 'conflict';

export interface QuestionDef {
  id: string;
  shape: QuestionShape;
  text: string;
}

export const SPIKE_QUESTIONS: QuestionDef[] = [
  // single×2：单点检索
  {
    id: 'Q1',
    shape: 'single',
    text: '这本书的作者想解决的核心问题是什么？',
  },
  {
    id: 'Q2',
    shape: 'single',
    text: '书里给出的最重要的一个结论是什么？',
  },
  // multi×4：应拆 2-4 个子问题
  {
    id: 'Q3',
    shape: 'multi',
    text: '这本书的核心论点是什么？作者用哪些证据支撑？有什么局限或反例？',
  },
  {
    id: 'Q4',
    shape: 'multi',
    text: '作者的方法论分几步？每一步的要点分别是什么？',
  },
  {
    id: 'Q5',
    shape: 'multi',
    text: '书中提到哪些具体数字或案例？它们分别用来说明什么？',
  },
  {
    id: 'Q6',
    shape: 'multi',
    text: '读完这本书，作者希望读者改变哪些具体行为？依据是什么？',
  },
  // chain×1：多步推理
  {
    id: 'Q7',
    shape: 'chain',
    text: '作者是如何一步步推出全书最终结论的？',
  },
  // none×2：书中无覆盖（测试低假阳率）
  {
    id: 'Q8',
    shape: 'none',
    text: '书里有讨论量子计算的原理吗？',
  },
  {
    id: 'Q9',
    shape: 'none',
    text: '书中对 2030 年足球世界杯的冠军有预测吗？',
  },
  // conflict×1：观点矛盾
  {
    id: 'Q10',
    shape: 'conflict',
    text: '书中有没有观点前后转变或互相矛盾的地方？',
  },
];

// ──────────────────────────────────────────────────────────────────
// 系统 prompt（两版）
// ──────────────────────────────────────────────────────────────────

const COMMON_SYSTEM = `你是研究代理。你的任务是对下方用户问题进行多轮检索研究，每轮都维护并完整输出研究状态。

## 研究状态结构

你必须维护一个研究状态，包含三个部分：

### 1. Thought（每轮更新）
- reconcile: 前轮与本轮发现的 reconcile/一致性（首轮描述初始观点）
- gap: 尚存的 gap/未回答的问题
- action: 本轮动作/下一步计划

### 2. Questions（全量清单，增量更新）
每个问题有 id、文本、当前状态（待检索/部分支撑/已支撑/书中无覆盖）、支撑证据编号列表。
已支撑的问题必须挂至少一个证据（Ei）。

### 3. New Evidence（本轮新增）
每条证据有编号（E1, E2, E3...全局递增，禁止重用/跳号）、源段落编号、逐字 quote、支持的问题列表。
\`\`\`
quote 必须是检索段落的【逐字复制】，禁止改写/概括/拼接。
source_para 填段落编号（[段落 N] 的 N）。
\`\`\`

## 状态 JSON 模板（字段名必须逐字使用，禁止改名/增删字段）

\`\`\`json
{
  "thought": {
    "reconcile": "前轮与本轮发现的一致性",
    "gap": "尚存的 gap/未回答的问题",
    "action": "本轮动作/下一步计划"
  },
  "questions": [
    {
      "id": "Q1",
      "text": "问题文本",
      "status": "待检索",
      "evidence": []
    }
  ],
  "new_evidence": [
    {
      "id": "E1",
      "source_para": 3,
      "quote": "逐字复制自段落的原文",
      "supports": ["Q1"]
    }
  ],
  "done": false
}
\`\`\`

**重点：字段名必须逐字使用（thought/questions/new_evidence/done/id/text/status/evidence/source_para/quote/supports/reconcile/gap/action），禁止改名、增加或删除字段。**

## 检索与终止规则

- 每轮要么发起 search_book_content 调用，要么置 done=true。
- 信息足够（核心问题已支撑）或确认书中无覆盖时，置 done=true 并停止检索。
- 单点问题允许只建一个 Q；multi/chain 问题应自动拆成 2~4 个子问题。`;

export const SPIKE_PROMPT_TEXT = `${COMMON_SYSTEM}

## 输出格式（通道 A：正文 JSON）

状态放在正文的 \`\`\`json 围栏块中输出，围栏外可写简短说明文字。
每个 JSON 块必须包含完整的当前状态（thought、questions、new_evidence、done）。
【硬性要求】即使本轮同时发起 search_book_content 调用，回复正文中也必须包含完整状态 JSON 块；只发工具调用、正文为空视为违规。`;

export const SPIKE_PROMPT_TOOL = `${COMMON_SYSTEM}

## 输出格式（通道 B：工具调用）

每轮【必须】调用 update_research_state 工具提交状态（参数为完整状态 JSON）。
若需检索，在同一轮并行调用 search_book_content；不再需检索时，仅提交 done=true 的状态。`;

// ──────────────────────────────────────────────────────────────────
// 通道 B 的工具定义
// ──────────────────────────────────────────────────────────────────

export function buildUpdateStateToolDef(): object {
  return {
    type: 'function',
    function: {
      name: 'update_research_state',
      description: '提交当前研究状态（子问题清单全量、本轮新增证据、Thought 三问）。每轮必须调用。',
      parameters: {
        type: 'object',
        properties: {
          thought: {
            type: 'object',
            properties: {
              reconcile: { type: 'string', description: '前轮与本轮发现的一致性/协调' },
              gap: { type: 'string', description: '尚存的 gap/未回答的问题' },
              action: { type: 'string', description: '本轮动作/下一步计划' },
            },
            required: ['reconcile', 'gap', 'action'],
          },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '问题编号（Q1, Q2, ...）' },
                status: {
                  type: 'string',
                  enum: ['待检索', '部分支撑', '已支撑', '书中无覆盖'],
                  description: '问题当前状态',
                },
                text: { type: 'string', description: '问题文本' },
                evidence: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '支持该问题的证据编号列表（E1, E2, ...）',
                },
              },
              required: ['id', 'status', 'text', 'evidence'],
            },
            description: '全量问题清单（每轮需完整输出）',
          },
          new_evidence: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '证据编号（E1, E2, ...，全局递增）' },
                source_para: { type: 'number', description: '[段落 N] 的 N' },
                quote: { type: 'string', description: '逐字复制自原文段落（禁止改写/概括）' },
                supports: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '支持的问题编号列表（Q1, Q2, ...）',
                },
              },
              required: ['id', 'source_para', 'quote', 'supports'],
            },
            description: '本轮新增证据',
          },
          done: {
            type: 'boolean',
            description: '是否已完成研究（true 时停止检索）',
          },
        },
        required: ['thought', 'questions', 'new_evidence', 'done'],
      },
    },
  };
}
