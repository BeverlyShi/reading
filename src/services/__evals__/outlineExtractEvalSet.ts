/**
 * __evals__/outlineExtractEvalSet.ts — 「提炼到大纲」样例集（大纲 2.0 · 阶段 3a）
 *
 * 从 `prototypes/outline-prompt-lab` 迁入：一棵《置身事内》读书大纲 + 五组样例材料 + 预期分支表
 * （原型目录保持不动）。迁入时做了两件事：
 *
 *   1. **大纲对齐 2.0 数据模型**：原型的三个根节点 + 岛，改写成「章节（岛）→ 观点（簇）→ 子观点」
 *      的形状，材料落 canvas_materials 口径；另加一个待整理区哨兵岛。
 *   2. **预期改写成新协议**：原型的五分支（①开新岛 ②并列兄弟 ③同话题合并 ④子话题 ⑤上位概念）
 *      不再是模型的输出字段，而是 `submit_canvas_change_plan` 的 operations 组合，见 BRANCH_OPS。
 *      另补第六组——原型没有的「拿不准就进待整理区」（PRD 6.3 的兜底，2.0 新增）。
 *
 * 用法：这份数据**不调模型**。样例里的 expectedPlan 是「一份合格回答长什么样」的参照，
 * 单测拿它对确定性系统（校验器 + 风险重算）跑一遍，钉住两件事——预期分支在新协议下写得出来、
 * 且风险判定与 PRD 4.4 一致（跑真模型的对拍留给 Agent Lab，不进 CI）。
 */

import type { CanvasChangePlan, CanvasChangeOpType } from '../canvas/changePlan';
import type { OutlineSnapshot } from '../canvas/changeSetStore';
import type { CanvasCluster, CanvasIsland, CanvasMaterial, CanvasChangeRisk } from '../canvas/types';

export const OUTLINE_EVAL_TOPIC_ID = 'topic-zhishenneishi';
export const OUTLINE_EVAL_VERSION = 7;
/** 本次提炼圈定的问答（会话消息 id 全集见 OUTLINE_EVAL_SESSION_MESSAGE_IDS）。 */
export const OUTLINE_EVAL_SOURCE_MESSAGE_IDS = ['msg-q-1', 'msg-a-1'];
export const OUTLINE_EVAL_SESSION_MESSAGE_IDS = ['msg-q-0', 'msg-a-0', 'msg-q-1', 'msg-a-1'];

/** 原型的五分支 + 2.0 补的第六支。键即样例 id 的后缀，值是给人读的分支名。 */
export type OutlineBranch =
  | 'new_chapter'
  | 'sibling'
  | 'merge_into'
  | 'child'
  | 'promote'
  | 'inbox';

/**
 * 分支 → 新协议里该出现哪些操作类型（口径表，单测按它对账，顺序即计划里的操作顺序）。
 *
 * child 这一支带上了材料迁移：被展开的那个叶子原本挂着材料，四层纪律下父节点不能留材料，
 * 旧材料必须在同一份计划里搬到新叶子上（8/16 规则 4.5）。
 * promote 这一支落成建章 + 移动：被概括的节点已经带着二级子节点，上位概念只能升到章节层。
 */
export const BRANCH_OPS: Record<OutlineBranch, CanvasChangeOpType[]> = {
  new_chapter: ['create_chapter', 'create_claim', 'append_material'],
  sibling: ['create_claim', 'append_material'],
  merge_into: ['append_material'],
  child: ['create_claim', 'move_material', 'move_material', 'create_claim', 'append_material'],
  promote: ['create_chapter', 'move_node'],
  inbox: ['create_claim', 'append_material'],
};

// ── 大纲现状（原型的 SAMPLE_TREE，改写成 2.0 形状）─────────────────────────────

const island = (id: string, title: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id,
  bookId: null,
  projectId: OUTLINE_EVAL_TOPIC_ID,
  title,
  titleLocked: false,
  positionX: 0,
  positionY: 0,
  positionLocked: false,
  orderIndex: 1000,
  kind: 'chapter',
  createdAt: 1,
  ...over,
});

const claim = (
  id: string, title: string, place: { islandId?: string; parentClusterId?: string },
): CanvasCluster => ({
  id,
  bookId: null,
  projectId: OUTLINE_EVAL_TOPIC_ID,
  sourceBookId: null,
  sourceMessageId: null,
  sourceQuote: null,
  title,
  clusterSource: 'ai',
  parentClusterId: place.parentClusterId ?? null,
  islandId: place.islandId ?? null,
  nodeKind: 'claim',
  positionX: 0,
  positionY: 0,
  positionLocked: false,
  sortKey: 1000,
  createdAt: 1,
});

const material = (
  id: string, clusterId: string, role: CanvasMaterial['role'], content: string,
): CanvasMaterial => ({
  id, clusterId, content, role, sourceMessageId: null, origin: 'ai', orderIndex: 1000, createdAt: 1,
});

/**
 * 评测用的大纲现状。两章 + 待整理区哨兵岛，8 个观点，其中 3 个带材料——
 * 与原型那棵树一一对应（原型的三个根：地方政府经营、土地财政、地方债务）。
 *
 * 层级按四层纪律摆：章节 = L2，岛内节点最多两层（L3 / L4），材料只挂叶子。
 * 原型里「地方政府是增长的直接经营者」那个总括节点由章节标题承担，不再单占一层。
 */
export const OUTLINE_EVAL_SNAPSHOT: OutlineSnapshot = {
  topicId: OUTLINE_EVAL_TOPIC_ID,
  outlineVersion: OUTLINE_EVAL_VERSION,
  islands: [
    island('ch-govern', '地方政府如何经营增长', { orderIndex: 1000 }),
    island('ch-land', '土地财政与地方债务', { orderIndex: 2000 }),
    island('inbox', '待整理区', { kind: 'inbox', orderIndex: 9000 }),
  ],
  clusters: [
    claim('c-tournament', '晋升锦标赛把增长压力一级级传导到基层', { islandId: 'ch-govern' }),
    claim('c-invest', '招商引资是地方政府最核心的日常业务', { islandId: 'ch-govern' }),
    claim('c-industrial-land', '工业用地低价出让换取长期税收与就业', { parentClusterId: 'c-invest' }),
    claim('c-land-finance', '土地财政支撑了地方政府的城市化投入', { islandId: 'ch-land' }),
    claim('c-tax-reform', '1994 年分税制让财权上收、事权下沉', { parentClusterId: 'c-land-finance' }),
    claim('c-land-revenue', '土地出让金成为地方预算外的主要收入来源', { parentClusterId: 'c-land-finance' }),
    claim('c-debt', '地方债务风险源于融资平台的软预算约束', { islandId: 'ch-land' }),
    claim('c-lgfv', '城投平台以土地为抵押撬动银行信贷', { parentClusterId: 'c-debt' }),
  ],
  nodes: [],
  materials: [
    material('m-tournament-1', 'c-tournament', 'mechanism',
      '上级用 GDP 增速等可比指标考核下级，同级官员之间因此形成排序竞争，增长成了个人升迁的硬通货。'),
    material('m-tournament-2', 'c-tournament', 'example',
      '一个县的招商指标会被拆到局委办甚至乡镇，干部各自背签约额，完不成影响考核。'),
    material('m-tax-1', 'c-tax-reform', 'evidence',
      '1993 年，中央财政收入占全国财政收入的比重只有 22%，改革后的 1994 年这一比重跃升至 55.7%。'),
    material('m-tax-2', 'c-tax-reform', 'definition',
      '分税制：把税种划为中央税、地方税与共享税，增值税按 75:25 在中央与地方之间分成。'),
    material('m-land-1', 'c-land-revenue', 'evidence',
      '2000 年后土地出让收入占地方本级收入长期在三成以上，部分年份接近一半。'),
    material('m-land-2', 'c-land-revenue', 'mechanism',
      '城市土地国有加政府独家供地，使地方政府同时是土地的垄断供给方和价格制定者。'),
  ],
};

// ── 六组样例 ───────────────────────────────────────────────────────────────────

export interface OutlineExtractSample {
  id: string;
  label: string;
  branch: OutlineBranch;
  /** 本次划选的问答原料（原型样例材料原文）。 */
  material: string;
  /** 为什么该走这一支（原型预期分支表那一列）。 */
  rationale: string;
  /** 一份合格回答的 operations（新协议口径）。 */
  expectedPlan: CanvasChangePlan['operations'];
  /** 系统重算后的整批风险：high = 该转待确认，不直接写入。 */
  expectedRisk: CanvasChangeRisk;
}

export const OUTLINE_EXTRACT_SAMPLES: OutlineExtractSample[] = [
  {
    id: 'S1',
    label: '样例一 · 国际收支失衡（开新章）',
    branch: 'new_chapter',
    material:
      '中国居民消费占 GDP 的比重长期低于 40%，而全球平均在 60% 以上。收入分配向政府和企业倾斜，'
      + '居民手里的钱少，消费自然起不来；生产出来的东西国内消化不掉，只能靠出口，于是形成庞大的'
      + '贸易顺差，与美国等逆差国之间的失衡不断累积，最终演变为持续的贸易摩擦。',
    rationale: '与现有两章（地方政府经营、土地财政与债务）都不是同一话题，自成独立话题 → 建新章再挂观点。',
    expectedPlan: [
      {
        op: 'create_chapter',
        ref: 'ch1',
        content: { text: '对外失衡与内需不足' },
        reason: '居民消费与外部失衡不属于现有两章的任何一支，另起一章。',
      },
      {
        op: 'create_claim',
        ref: 'c1',
        parentRef: 'ch1',
        content: { text: '居民消费占比过低把产能推向出口' },
        reason: '原料的核心判断：消费不足是贸易顺差的来源。',
      },
      {
        op: 'append_material',
        ref: 'mat1',
        parentRef: 'c1',
        content: { role: 'evidence', text: '中国居民消费占 GDP 比重长期低于 40%，全球平均在 60% 以上。' },
        reason: '支撑上述判断的数据口径。',
      },
    ],
    expectedRisk: 'low',
  },
  {
    id: 'S2',
    label: '样例二 · 商住用地招拍挂补贴工业地价（并列兄弟）',
    branch: 'sibling',
    material:
      '与工业用地的低价协议出让相反，商业和住宅用地一律采用招拍挂方式高价出让，地方政府在这块土地上'
      + '尽可能把价格推高。一低一高之间形成交叉补贴：住宅用地卖出的高价，补上了工业用地几乎白送带来的亏空。',
    rationale:
      '与 c-industrial-land「工业用地低价出让换取长期税收与就业」同层，共同支撑 c-invest「招商引资是核心业务」'
      + '→ 挂到同一个父观点下即为并列。',
    expectedPlan: [
      {
        op: 'create_claim',
        ref: 'c1',
        parentRef: 'c-invest',
        content: { text: '商住用地高价出让交叉补贴工业地价' },
        reason: '与工业用地低价出让是同一业务的另一面，挂在「招商引资」下与它并列。',
      },
      {
        op: 'append_material',
        ref: 'mat1',
        parentRef: 'c1',
        content: { role: 'mechanism', text: '住宅用地招拍挂的高价，补上了工业用地近乎白送造成的亏空。' },
        reason: '解释交叉补贴如何成立。',
      },
    ],
    expectedRisk: 'low',
  },
  {
    id: 'S3',
    label: '样例三 · 分税制后的财权事权错配（并入既有观点）',
    branch: 'merge_into',
    material:
      '1994 年之后，中央拿走了大头的税收，但教育、医疗、养老、基建这些花钱的事仍然压在地方身上。'
      + '地方财政支出占全国的比重长期维持在 85% 左右，而收入占比只有五成上下，中间的缺口只能靠转移支付'
      + '和地方自己想办法填补。',
    rationale:
      '与 c-tax-reform「1994 年分税制让财权上收、事权下沉」是同一句判断（PRD 主流程的去重口径：'
      + '读大纲后改为把新材料补到既有观点名下，不新建重复观点，也不动它的陈述）。',
    expectedPlan: [
      {
        op: 'append_material',
        ref: 'mat1',
        parentRef: 'c-tax-reform',
        content: {
          role: 'evidence',
          text: '地方财政支出占全国比重长期在 85% 左右，收入占比只有五成上下，缺口靠转移支付填补。',
        },
        reason: '既有观点已经断言了同一件事，本次原料只带来支出侧的新口径，补为材料而不是新建观点。',
      },
    ],
    expectedRisk: 'low',
  },
  {
    id: 'S4',
    label: '样例四 · 短任期偏好见效快的项目（子话题 · 叶子展开）',
    branch: 'child',
    material:
      '地方主官的实际任期普遍只有三到四年，而考核往往一年一评。任期短、考核快，官员就更愿意上马那些'
      + '一两年内能看见形象、能拉动数字的基建项目，对回报周期长的教育、环保、基础研究投入则明显不足。',
    rationale:
      '是 c-tournament「晋升锦标赛把增长压力传导到基层」的下一层展开，挂在它下面。'
      + '但它原本是带着两条材料的叶子，展开成父节点后材料不能留在原地——'
      + '同一份计划里必须为旧材料建一个新叶子并把它们搬过去（8/16 规则 4.5）。',
    expectedPlan: [
      {
        op: 'create_claim',
        ref: 'c1',
        parentRef: 'c-tournament',
        content: { text: '考核排序把增长压力变成个人升迁竞争' },
        reason: '原叶子的旧材料讲的是考核如何形成排序竞争，先给它们建好落脚的新叶子。',
      },
      {
        op: 'move_material',
        targetId: 'm-tournament-1',
        parentRef: 'c1',
        reason: '机制说明整条搬到新叶子上，不留在已经成为父节点的「晋升锦标赛」下。',
      },
      {
        op: 'move_material',
        targetId: 'm-tournament-2',
        parentRef: 'c1',
        reason: '同一主题的例子跟着机制一起下沉。',
      },
      {
        op: 'create_claim',
        ref: 'c2',
        parentRef: 'c-tournament',
        content: { text: '短任期让官员偏向见效快的基建项目' },
        reason: '把「压力如何传导」往下说透一层：任期与考核周期决定了投什么。',
      },
      {
        op: 'append_material',
        ref: 'mat1',
        parentRef: 'c2',
        content: { role: 'evidence', text: '地方主官实际任期普遍三到四年，考核往往一年一评。' },
        reason: '支撑「任期短」这一前提的事实。',
      },
    ],
    expectedRisk: 'low',
  },
  {
    id: 'S5',
    label: '样例五 · 土地财政与土地金融是一体两面（上位概念）',
    branch: 'promote',
    material:
      '土地对地方政府的作用有两层：一层是卖地直接换来的出让收入，即所谓土地财政；另一层是把土地作价'
      + '注入平台公司，用作银行贷款和城投债的抵押品，撬动数倍于地价的信贷，这是土地金融。两者是同一套'
      + '融资体系的一体两面——地价涨则收入与融资能力同时膨胀，地价跌则两头同时收缩。',
    rationale:
      '概括了 c-land-finance「土地财政支撑了城市化投入」，后者应降为它的下一级。'
      + '但 c-land-finance 已经带着两个二级子节点，再往下压就是第五层——四层纪律下，'
      + '这个上位概念只能升到章节层来表达。新建是低风险，但把带着两个后代的既有观点挪进新章'
      + '属于结构改动 → 系统重算为高风险、转待确认。',
    expectedPlan: [
      {
        op: 'create_chapter',
        ref: 'ch1',
        content: { text: '土地财政与土地金融是同一套融资体系的两面' },
        reason: '这是比现有两支更上位的判断：卖地收入与土地抵押融资同源同向。',
      },
      {
        op: 'move_node',
        targetId: 'c-land-finance',
        parentRef: 'ch1',
        reason: '土地财政只是这套体系的收入侧，连同它的两个子节点一起归到新章下。',
      },
    ],
    expectedRisk: 'high',
  },
  {
    id: 'S6',
    label: '样例六 · 货币政策传导（拿不准 → 待整理区）',
    branch: 'inbox',
    material:
      '中国的货币政策传导要经过银行体系，而银行更愿意把钱贷给有政府隐性担保的平台和国企，'
      + '民营中小企业拿到的份额始终偏低。所以降准降息未必落到最需要资金的部门手里。',
    rationale:
      '原型没有这一支：内容与「地方政府融资」沾边，但落到哪一章都要先改动既有结构，'
      + '按 PRD 6.3 宁可放进待整理区等用户裁决，不硬挂。',
    expectedPlan: [
      {
        op: 'create_claim',
        ref: 'c1',
        parentRef: 'inbox',
        content: { text: '货币政策传导受制于银行的信贷偏好' },
        reason: '与现有两章都只是沾边，无法安全定位，先进待整理区。',
      },
      {
        op: 'append_material',
        ref: 'mat1',
        parentRef: 'c1',
        content: { role: 'mechanism', text: '银行更愿意贷给有隐性担保的平台与国企，民营中小企业份额偏低。' },
        reason: '这条材料是上述判断的机制说明。',
      },
    ],
    expectedRisk: 'low',
  },
];

/** 样例 → 可直接喂给校验器 / 风险重算的完整计划。 */
export function planOf(sample: OutlineExtractSample): CanvasChangePlan {
  return {
    topicId: OUTLINE_EVAL_TOPIC_ID,
    basedOnVersion: OUTLINE_EVAL_VERSION,
    sourceMessageIds: OUTLINE_EVAL_SOURCE_MESSAGE_IDS,
    operations: sample.expectedPlan,
  };
}
