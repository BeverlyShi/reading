/**
 * canvasExtractService.ts — 对话驱动画布（BEV-113 / C1 BEV-118 / C 方案 S2 BEV-129）AI 提取层
 *
 * 输入一条 AI 回复文本，调用 DeepSeek 按「边界规则」提取一张富节点有向图：
 *   - 静态属性（定义/例子/区别/特点）→ 进节点 sections（5 积木：text/list/table/timeline/quote）
 *   - 推理步骤链（真实因果/先后）→ 才画成边；并列不串、关系 type 4 选 1、图可以很轻
 *
 * 节点产出 { label, role, summary, sections } → 收敛为 ExtractedNode.detail（NodeDetail | null）。
 * 复用 aiChatService 同款 aiFetch（超时+重试）+ getApiKey；模型常量见 deepseekModels（flash + 关思考）。
 *
 * 返回的 nodes 已分配好 nodeId；edges 的 source/target 已按 AI 返回的 index 解析为 nodeId。
 * - nodes 为空 → 视为「无可提炼结构」（上层提示，不入库）
 * - 解析彻底失败 → throw（上层提示「提炼失败，请重试」）；不降级为单节点
 */

import { aiFetch, readChunkIdleGuarded } from './aiHttp';
import { getApiKey } from './translationService';
import { parseJsonLoose } from './jsonParse';
import type { BookContext } from './aiChatService';
import {
  REL_TYPES, REL_LABEL_CN, sanitizeSections,
  type RelationshipType, type NodeDetail, type NodeRole,
} from './canvasService';
import { EXTRACT_MODEL, THINKING_OFF, EXTRACT_MAX_TOKENS } from './deepseekModels';

const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

// 上限定位为「安全护栏」而非主动约束；主动控量靠 prompt 的「并列项合并为带 list 的节点」
const MAX_NODES = 10;
const MAX_EDGES = 12;

// ── 对外类型 ────────────────────────────────────────────────────────────────

export interface ExtractedNode {
  id: string;
  label: string;
  /** 富节点结构化详情。S2 抽取的节点恒有 detail（内容稀薄时为卡片外壳 {role, 空摘要, 空积木}）；
   *  null 严格保留给 S2 之前的旧节点（S1 契约），抽取层不再产出 null。 */
  detail: NodeDetail;
}

export interface ExtractedEdge {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  relationshipType: RelationshipType;
  relationshipLabel: string;
}

export interface ExtractedGraph {
  nodes: ExtractedNode[];
  edges: ExtractedEdge[];
  /** 簇主题：结合「用户问题 + AI 回复」提炼的一句话标题（BEV-153）。
   *  normalizeGraph 恒会产出（可能空串）；类型上可选仅为兼容历史测试夹具。 */
  title?: string;
}

/**
 * BEV-165 首版草图提速：流式抽取的实时进度。
 * 边收边扫描已生成 JSON 里的 title / label，把"识别到的概念"即时报给 UI——
 * 总耗时不变，但用户首字 1-3 秒就看到进度，替代零反馈的死等转圈。
 */
export interface ExtractProgress {
  /** 已识别的簇主题（出现一次后保持） */
  title?: string;
  /** 已识别的节点名（累积、去重） */
  labels: string[];
}

type ProgressCb = (p: ExtractProgress) => void;

/**
 * 从（可能未收完的）抽取 JSON 文本里扫出"已闭合"的 title 与全部 label（按出现顺序，含潜在重复）。
 * 半截的字符串（引号尚未配对）天然不匹配，故流式途中只会读到完整字段——无需等整段 JSON 收完。
 * 纯函数，供流式进度增量上报使用（去重由调用方维护跨片状态）。
 */
export function parseExtractProgress(text: string): { title?: string; labels: string[] } {
  const tm = text.match(/"title"\s*:\s*"([^"]+)"/);
  const labels: string[] = [];
  const re = /"label"\s*:\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) labels.push(m[1]);
  return { title: tm ? tm[1] : undefined, labels };
}

// 簇主题标题长度护栏（模型偶尔超长时硬截）
const TITLE_MAX = 40;
// 拼进 prompt 的用户提问截断长度（提问通常很短，仅作 token 护栏）
const QUESTION_MAX = 200;

// ── Prompt ────────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = '你是知识结构提取助手，只返回 JSON，不输出其他任何内容。';

function buildHeader(ctx: BookContext): string {
  return `书名：${ctx.title}  作者：${ctx.author || '未知'}  章节：${ctx.currentChapter || '未知'}`;
}

// 抽取与「重出修正」共用的同一套边界规则 + schema + 返回格式（单一事实源，杜绝两套规则漂移）
const EXTRACT_RULES = `━━ 核心边界规则（最重要，逐条信息都先问自己）━━
· 静态属性（它是什么、和什么不同、有什么特点、举什么例子）→ 进该概念节点的 sections，不要画成边。
· 节点资格闸门（决定一段内容配不配做独立节点）：只有「能独立成立、且可能在别处复用或被再追问的主张 / 反驳 / 行动」才升级为画布节点。某个主张「内部怎么一步步运作」的机制 / 证据步骤（如 A 激活 B、B 再通知 C）不单独成节点。
· 唯一性（去重）：同一个信息点只能出现一次——要么作为某节点的一条 list/积木内容，要么单独成节点，二者不可兼得。只有需要被单独连边或追问的点，才从 list 里升格为独立节点；否则就留在 list 里，不要既进 list 又单列成节点。
· 概念与其状态不拆分：一个概念（如「免疫系统」「血糖」）和它的某种异常状态（「免疫力下降」「血糖失控」）是同一个节点，不要拆成两个再用边相连——那会得到「X 导致 X紊乱」这种读不通的自指边。做法：只保留一个节点（以回答重心命名），上游诱因连进来、下游后果连出去；「它是什么 / 它怎么失调」写进这个节点的积木。
· 标题与内容相符、选对核心概念：节点 label 必须如实概括它 sections 里的内容。若整段回答主要在讲「某方案 / 方法 / 协议怎么做」，核心 concept 就以这个方案命名，把具体做法收进它的 sections；它所解决的问题另立一个小节点，用 addresses 连过去（方案→问题）。绝不要把一堆解决办法塞进一个以「问题」命名的节点里——那会让标题与内容打架。
· 机制步骤链 → 收进它所解释的那个主张节点的一个 timeline（或 list）积木，按步骤逐条列出，而不是拆成 N 个节点再用边串起来。
· 排版不等于结构：回答里的编号（1/2/3）、加粗小标题、分点列表只是版式，绝不能机械地「一个小标题 = 一个节点」。先判断这些小标题是不是同一个主张的并列机制 / 并列后果——若是，合并进父节点的一个 list 积木（每项一行），而不是各拆一个节点。
· 下游波及 / 连锁反应也算机制：某主张的「次级影响、连锁波及、中间环节」（A 紊乱 → 进而扰乱 B → 再波及 C）属于该主张内部的展开，收进它的 timeline/list 积木，不要把这些中间环节 B、C 各拆成节点再用边串成下游链。（只有真正独立的重大主张或最终结论才仍可成节点。）
· 推理步骤链（多个各自独立成立的主张之间真有因果/先后）→ 才画成关系边。
· 图可以很轻甚至几乎没有：纯机制解释型回答就只产「1 个富节点（机制进 timeline 积木）+ 空 edges」，禁止为了凑图把机制内部步骤拆成节点硬造边。

━━ 节点 ━━
每个节点输出：
· label：3-10 字标题，不要用「等 / …」省略，细节进 sections。
· role："concept"（围绕展开的核心概念，分区丰富）或 "point"（独立成立的论点/反驳/行动节点，可只有简短说明；机制内部步骤不在此列，应收进 concept 的积木）。允许多个 concept。
· summary：折叠态显示的一行摘要。concept 必填；point 也尽量给一句（哪怕一句话概括），避免只有 label 的光杆节点。
· sections：节点内分区数组，每项按内容选 type（只能用下面 5 种，不要发明新 type）：
   - text     文本/定义     { "type":"text","title":"","body":"" }
   - list     例子/并列后果  { "type":"list","title":"","items":["",""] }
   - table    A vs B 对比    { "type":"table","title":"","headers":["",""],"rows":[["",""]] }
   - timeline 随时间演变     { "type":"timeline","title":"","items":[{"time":"","label":""}] }
   - quote    书中原文        { "type":"quote","title":"","body":"","source":"" }
没有合适分区内容的节点，sections 给空数组即可。
· 数据保真：数字、统计、比例、引文只能照搬下方 AI 回复中明确出现的内容，绝不补全、估算或推断；原文没写的数据，宁可不放进 table/quote/text，也不要自行编造。

━━ 边（关系）━━
· relationship_type 只能 5 选 1，每类方向固定（source→target）。按下面口诀 + 正反例判断，最容易错的是方向，务必照着正例摆 source/target：
   - caused_by（因果）｜方向：因 → 果
       ✓ 慢性压力 —caused_by→ 神经炎症（压力 导致 炎症）
       ✗ 神经炎症 —caused_by→ 慢性压力（把果当成了因，错）
   - composed_of（组成）｜方向：整体 → 部分
       ✓ Harness —composed_of→ 控制面（Harness 含 控制面）
       ✗ 控制面 —composed_of→ Harness（把部分当成了整体，错）
   - supports（支撑）｜方向：论据/证据 → 它支撑的主张
       ✓ 实验数据 —supports→ 该结论（数据 支撑 结论）
       ✗ 该结论 —supports→ 实验数据（方向反了，错）
   - addresses（解决/对治）｜方向：解决方案 → 它解决的问题
       【凡是「对策 / 办法 / 协议 / 建议 / 行动」对治某个「问题 / 危害 / 症状」，一律用 addresses，方向永远是 方案→问题；不要错用 supports 或 caused_by。】
   - contrasts_with（对比，无方向）：两者并置对照即可，谁 source 谁 target 都行
· relationship_label 用 2-4 字精确动词（如「引发」「损害」「扰乱」「缓解」「修复」），但 type 仍须落在上面 5 类。
· supports 只用于「用证据 / 论据论证某主张」；表示「加剧 / 恶化 / 放大 / 增强」的因果增强一律用 caused_by（标签可写「加剧」，但 type 是 caused_by）。
· 并列不串：同源的多个并列后果，各自从核心概念连出，禁止互相串成 A→B→C。
· 并列边同类型：从同一个源头连出的多条并列边，relationship_type 必须一致，禁止一半 composed_of 一半 caused_by。

━━ 控量 ━━
· 节点 ≤ ${MAX_NODES}、边 ≤ ${MAX_EDGES}。内容多时，把并列项合并成一个带 list 的节点，保持图清爽。
· 若回复没有可提炼结构（纯反问/寒暄）→ 返回空 nodes 数组。

━━ 示例：机制链该收进积木、而不是拆成节点 ━━
回复大意：「熬夜看手机扰乱睡眠——蓝光激活视网膜 ipRGCs → ipRGCs 向大脑主时钟 SCN 发"天亮了"假信号 → SCN 抑制松果体分泌褪黑素，于是清醒焦虑。防蓝光眼镜没用，因为问题在大脑感光而非眼睛。根本办法是睡前 30-60 分钟远离屏幕。」
✓ 正确（3 个节点）：① 蓝光扰乱昼夜节律(concept)——把「ipRGCs 感光 → SCN 收到假信号 → 松果体停产褪黑素」三步放进一个 timeline 积木；② 防蓝光眼镜无效(point，反驳)；③ 睡前远离屏幕(point，行动/对策)。边：①—contrasts_with—②；③—addresses—①（睡前远离屏幕 解决 蓝光扰乱昼夜节律，方向是 方案→问题）。
✗ 错误：把 ipRGCs / SCN / 松果体 各做成一个节点再用边串成链——这是把「①内部怎么运作」的机制步骤误当成了独立主张，画布会被冗余节点塞乱。

━━ 示例：编号小标题罗列 ≠ 多个节点 ━━
回复大意：用「#### 1 攻击血清素 / #### 2 血糖过山车 / #### 3 削减BDNF / #### 4 点燃炎症」四个小标题，罗列「某物质从四条通路危害大脑」，最后给「高危组合」和「错峰建议」。
✓ 正确（3 个节点）：① 该物质危害大脑(concept)——把四条通路合并进一个 list 积木（每条一行）；② 高危组合(point)；③ 错峰建议(point，行动卡，默认不连边)。边：②—caused_by(加剧)→①。
✗ 错误：把四个小标题各拆一个节点再都从①连出——四个小标题只是版式，本质是同一主张的并列机制，应收进①的一个 list；更不能让这组并列边一半 composed_of 一半 caused_by。

返回格式（只返回 JSON）：
{
  "title": "",
  "nodes": [
    { "index": 0, "label": "", "role": "concept", "summary": "",
      "sections": [ { "type": "text", "title": "", "body": "" } ] }
  ],
  "edges": [
    { "source": 0, "target": 1, "relationship_type": "caused_by", "relationship_label": "" }
  ]
}`;

function buildUserPrompt(messageContent: string, ctx: BookContext, question?: string): string {
  const q = question?.trim().slice(0, QUESTION_MAX);
  const qaBlock = q ? `用户问题：${q}\n\nAI 回复：${messageContent}` : `AI 回复：${messageContent}`;
  return `${buildHeader(ctx)}

把下面这段${q ? '问答' : 'AI 回复'}抽取成一张「富节点 + 关系」的知识图。
另外给整张图起一个主题标题 title：${q ? '结合「用户问题 + AI 回复」' : '概括 AI 回复'}，一句话、≤20 字、必须完整成词不得半截，作为这张图的标题。图本身只从 AI 回复抽取，问题仅用于理解主题。

${EXTRACT_RULES}

${qaBlock}`;
}

/** 把上一版图序列化为与返回格式同构的 index-based JSON，供「重出修正」prompt 引用 */
function serializeGraphForPrompt(g: ExtractedGraph): string {
  const idToIndex = new Map<string, number>();
  g.nodes.forEach((n, i) => idToIndex.set(n.id, i));
  const nodes = g.nodes.map((n, i) => ({
    index: i,
    label: n.label,
    role: n.detail.role,
    summary: n.detail.summary,
    sections: n.detail.sections,
  }));
  const edges = g.edges
    .filter(e => idToIndex.has(e.sourceNodeId) && idToIndex.has(e.targetNodeId))
    .map(e => ({
      source: idToIndex.get(e.sourceNodeId)!,
      target: idToIndex.get(e.targetNodeId)!,
      relationship_type: e.relationshipType,
      relationship_label: e.relationshipLabel,
    }));
  return JSON.stringify({ nodes, edges }, null, 2);
}

/**
 * 重出修正 prompt（BEV-134）：喂「上一版图 + 用户一句修正指令」，让模型【重出整张图】，
 * 而非增量改 JSON（增量改会误伤未提及节点，放大非确定性）。沿用与首次抽取完全相同的规则与返回格式。
 */
function buildRevisePrompt(prev: ExtractedGraph, instruction: string, ctx: BookContext): string {
  return `${buildHeader(ctx)}

下面是上一版「富节点 + 关系」知识图（结构数据），以及用户的一句修正要求。请据此【重出一整张完整的图】：
· 不是只改某一处，而是按修正要求把整张图重新输出一遍；不要保留被用户否定的结构。
· 与修正无关的部分尽量保持稳定（label / role / sections 不要无谓改写）。
· 沿用下面与首次抽取完全相同的边界规则、5 积木 schema 与返回格式。

${EXTRACT_RULES}

━━ 上一版图（structure JSON，index 为节点序号）━━
${serializeGraphForPrompt(prev)}

━━ 用户的修正要求 ━━
${instruction}`;
}

// ── JSON 解析容错 ──────────────────────────────────────────────────────────────

interface RawNode {
  index?: number;
  label?: string;
  role?: string;
  summary?: string;
  sections?: unknown;
}
interface RawEdge { source?: number; target?: number; relationship_type?: string; relationship_label?: string }
interface RawGraph { title?: string; nodes?: RawNode[]; edges?: RawEdge[] }

// ── 主流程 ──────────────────────────────────────────────────────────────────

/**
 * 流式读取抽取响应（BEV-165）：边收边把已生成 JSON 里的 title / label 扫出来报进度。
 * 返回完整正文 + finish_reason（与非流式路径同构，后续 parseJsonLoose 解析不变）。
 * 降级：Tauri 环境若拿不到 ReadableStream（res.body 为空），退回一次性 json()。
 */
async function readExtractStream(
  res: Response,
  onProgress: ProgressCb,
): Promise<{ content: string; finishReason: string }> {
  if (!res.body) {
    const data = await res.json();
    const choice = data.choices?.[0];
    return { content: choice?.message?.content ?? '', finishReason: choice?.finish_reason ?? '' };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finishReason = '';
  let currentTitle: string | undefined;
  const seenLabels = new Set<string>();

  // 扫描当前累积正文，增量报进度：title 一旦出现即固定，label 跨片去重后只报新增的
  const scan = () => {
    const { title, labels } = parseExtractProgress(full);
    if (title) currentTitle = title;
    let fresh = false;
    for (const l of labels) {
      if (!seenLabels.has(l)) { seenLabels.add(l); fresh = true; }
    }
    if (currentTitle || fresh) onProgress({ title: currentTitle, labels: [...seenLabels] });
  };

  while (true) {
    // BEV-298 P1：空闲超时兜底——服务器不回 [DONE]/连接半死时不再永久等待
    const { done, value } = await readChunkIdleGuarded(reader);
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') return { content: full, finishReason };
      try {
        const choice = JSON.parse(data).choices?.[0];
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        const token: string = choice?.delta?.content ?? '';
        if (token) full += token;
      } catch { /* 忽略格式异常行 */ }
    }
    scan();
  }
  return { content: full, finishReason };
}

/**
 * 抽取与重出共用的模型调用：仅 user prompt 不同，请求体 / 容错 / 解析完全一致。
 * 传入 onProgress → 走流式（实时报进度）；不传 → 走非流式（原行为，测试夹具沿用）。
 * 两条路径最终都走同一套 parseJsonLoose + normalizeGraph，无质量差异。
 */
async function callExtractModel(userPrompt: string, onProgress?: ProgressCb): Promise<ExtractedGraph> {
  const apiKey = await getApiKey();
  if (!apiKey) throw new Error('未配置 DeepSeek API Key，请在设置中填写。');

  const streaming = !!onProgress;
  // BEV-298 P1：走 aiFetch（超时 + 429/5xx/网络错重试）。流式头部先到、正文挂起由
  // readExtractStream 的空闲超时兜底；非流式头部在生成完毕后才到，超时覆盖整段生成。
  const res = await aiFetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: EXTRACT_MODEL,
      // 关思考：不再产生隐藏推理 token，整个预算给到 JSON 正文，消除截断风险（非思考模式方可用 temperature）
      thinking: THINKING_OFF,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.1,
      max_tokens: EXTRACT_MAX_TOKENS,
      ...(streaming ? { stream: true } : {}),
    }),
  }, { timeoutMs: streaming ? 60_000 : 120_000 });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`DeepSeek ${res.status}: ${errText.slice(0, 120)}`);
  }

  let content: string;
  let finishReason: string;
  if (streaming) {
    ({ content, finishReason } = await readExtractStream(res, onProgress!));
  } else {
    const data = await res.json();
    const choice = data.choices?.[0];
    finishReason = choice?.finish_reason ?? '';
    content = choice?.message?.content ?? '';
  }

  // 额度耗尽 → 输出被截断；不静默吞残缺 JSON，给出明确原因让上层提示重试
  if (finishReason === 'length') {
    throw new Error('回复过长，提取被截断（finish_reason=length）');
  }

  const raw = parseJsonLoose<RawGraph>(content);
  return normalizeGraph(raw);
}

export async function extractLogicGraph(
  messageContent: string,
  ctx: BookContext,
  question?: string,
  onProgress?: ProgressCb,
): Promise<ExtractedGraph> {
  return callExtractModel(buildUserPrompt(messageContent, ctx, question), onProgress);
}

/**
 * 重出修正（BEV-134 单轮自然语言修正）：传入上一版图 + 用户一句修正指令，重出整张图。
 * 复用 extractLogicGraph 的请求体 / normalizeGraph / sanitizeSections，全程同一容错路径。
 * 单轮：调用方负责「一次发送 = 一次调用、无自动多轮」。
 */
export async function reviseLogicGraph(
  prev: ExtractedGraph,
  instruction: string,
  ctx: BookContext,
  onProgress?: ProgressCb,
): Promise<ExtractedGraph> {
  return callExtractModel(buildRevisePrompt(prev, instruction, ctx), onProgress);
}

/**
 * 把单个 raw 节点收敛为富节点详情。S2 产出的节点恒有 detail——即便 AI 只给了 label
 * （摘要、积木皆空），也返回卡片外壳 {role, '', []}，由渲染层显示为「标题+角色标签」的
 * 一致卡片，而非回退旧小标签。null 严格保留给 S2 之前的旧节点（S1 契约），此处不再产出 null。
 */
function toDetail(n: RawNode): NodeDetail {
  const role: NodeRole = n.role === 'concept' ? 'concept' : 'point';
  const summary = typeof n.summary === 'string' ? n.summary.trim() : '';
  const sections = sanitizeSections(n.sections);
  return { role, summary, sections };
}

/** 将模型返回的 index 引用转换为稳定 nodeId，并做约束/有效性过滤 + 逐积木净化 */
function normalizeGraph(raw: RawGraph): ExtractedGraph {
  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, TITLE_MAX) : '';
  const rawNodes = (raw.nodes ?? [])
    .filter(n => typeof n?.label === 'string' && n.label.trim().length > 0)
    .slice(0, MAX_NODES);

  // index → nodeId 映射（以数组下标兜底，兼容模型不给 index 的情况）
  const indexToId = new Map<number, string>();
  const nodes: ExtractedNode[] = rawNodes.map((n, i) => {
    const id = crypto.randomUUID();
    const idx = typeof n.index === 'number' ? n.index : i;
    indexToId.set(idx, id);
    return { id, label: n.label!.trim(), detail: toDetail(n) };
  });

  if (nodes.length === 0) return { nodes: [], edges: [], title };

  const edges: ExtractedEdge[] = [];
  for (const e of raw.edges ?? []) {
    if (edges.length >= MAX_EDGES) break;
    const sourceId = indexToId.get(e.source as number);
    const targetId = indexToId.get(e.target as number);
    if (!sourceId || !targetId || sourceId === targetId) continue;

    const type = REL_TYPES.includes(e.relationship_type as RelationshipType)
      ? (e.relationship_type as RelationshipType)
      : null;
    if (!type) continue;

    const label = (typeof e.relationship_label === 'string' && e.relationship_label.trim())
      ? e.relationship_label.trim()
      : REL_LABEL_CN[type];

    edges.push({
      id: crypto.randomUUID(),
      sourceNodeId: sourceId,
      targetNodeId: targetId,
      relationshipType: type,
      relationshipLabel: label,
    });
  }

  return { nodes, edges, title };
}

/**
 * 选新簇有向图的「根节点」——用于 S5（BEV-132）锚点边的连接目标（决策 B：连漏斗顶端）。
 * 规则：无入边（从不作为任何边 target）的节点即源头；多个源头优先 concept；
 * 全是有入边（罕见，如含环）则退回首个节点。空图返回 null。
 */
export function pickClusterRoot(graph: ExtractedGraph): ExtractedNode | null {
  if (graph.nodes.length === 0) return null;
  const targets = new Set(graph.edges.map(e => e.targetNodeId));
  const roots = graph.nodes.filter(n => !targets.has(n.id));
  return roots.find(n => n.detail.role === 'concept') ?? roots[0] ?? graph.nodes[0];
}
