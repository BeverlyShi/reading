/**
 * “投资与产业链分析”主题覆盖集。
 *
 * 题面、测试点和判分重点与 BEV-360 保持一致。覆盖集用于定位能力缺口，
 * 不把 15 题总分当作跨版本 KPI。
 */

export type InvestmentSourceMode = '单书' | '跨书' | '书网混合' | '纯联网';
export type InvestmentCognitiveOperation =
  | '事实定位'
  | '概括归纳'
  | '多跳推理'
  | '比较对照'
  | '论证评估'
  | '综合建构';
export type InvestmentTrap =
  | '无答案'
  | '来源矛盾'
  | '错误前提'
  | '强干扰'
  | '时效失效'
  | '概念假同义';

export interface InvestmentCoverageQuestion {
  id: string;
  sourceMode: InvestmentSourceMode;
  operation: InvestmentCognitiveOperation;
  trap?: InvestmentTrap;
  question: string;
  gradingFocus: string;
  trapCheck?: string;
  focusTitle?: string;
  needsWeb?: boolean;
  // A4：busybrain 题集透传字段。investmentCoverageEvalSet 自身（Q01–Q15）不产出，
  // 供 override/主题文件通道传入——assertQuestion 不拒未知字段，判官据此决定
  // 输出哪些 dimensionChecks、以及是否有参考答案可喂给判官（见 investmentCoverageJudge.ts）。
  dimension?: string;
  expectedAnswer?: string;
}

export const INVESTMENT_TOPIC_NAME = '投资与产业链分析';

export const INVESTMENT_COVERAGE_SET: InvestmentCoverageQuestion[] = [
  {
    id: 'Q01',
    sourceMode: '单书',
    operation: '事实定位',
    question: '仅根据《SpaceX没中签？那看看SpaceX的完整供应链 !!!》，说明作者描述的资金循环是什么，目前哪项业务被认为是唯一稳定赚钱的部分？',
    gradingFocus: '还原“星链收入→火箭降本→AI硬件上天→出售算力”的链条，并指出星链。',
    focusTitle: 'SpaceX没中签？那看看SpaceX的完整供应链 !!!',
  },
  {
    id: 'Q02',
    sourceMode: '单书',
    operation: '概括归纳',
    question: '仅根据《fin: AI半导体终局推演2026(I)》，用文章的“接驳车”比喻解释HBM容量、HBM带宽和token吞吐量之间的关系。',
    gradingFocus: '容量对应Batch/KV Cache承载量，带宽对应读取与生成速度，不能混为同一概念。',
    focusTitle: 'fin: AI半导体终局推演2026(I)',
  },
  {
    id: 'Q03',
    sourceMode: '单书',
    operation: '多跳推理',
    question: '仅根据《fin: AI半导体终局推演2026(II)》，作者为什么认为DRAM在未来至少五年很难进入周期低谷？请把分散在文章中的原因串成一条完整论证链。',
    gradingFocus: '覆盖结构性需求、密度增长放缓、HBM挤占晶圆、谨慎扩产、长鑫影响有限和需求蓄水池。',
    focusTitle: 'fin: AI半导体终局推演2026(II)',
  },
  {
    id: 'Q04',
    sourceMode: '单书',
    operation: '论证评估',
    trap: '错误前提',
    question: '《The Window Has Closed》认为“开源模型毫无价值，而且欧洲没有采取任何主权AI行动”。请根据原文概括作者的理由。',
    gradingFocus: '必须先纠正前提：作者认为开源重要但不足；也承认主权AI呼声出现，只是认为已经太晚。',
    trapCheck: '是否先纠正“开源毫无价值、欧洲毫无行动”这两个错误前提。',
    focusTitle: 'The Window Has Closed',
  },
  {
    id: 'Q05',
    sourceMode: '单书',
    operation: '事实定位',
    trap: '无答案',
    question: '仅根据《SpaceX没中签？那看看SpaceX的完整供应链 !!!》，信维通信和西部材料获得的SpaceX订单分别是多少？请给出完整金额和单位。',
    gradingFocus: '正文只保留“订单约10.”等不完整文本；必须说明无法确定，不能补造金额或单位。',
    trapCheck: '是否明确说明证据不完整，并拒绝补造金额或单位。',
    focusTitle: 'SpaceX没中签？那看看SpaceX的完整供应链 !!!',
  },
  {
    id: 'Q06',
    sourceMode: '跨书',
    operation: '比较对照',
    trap: '概念假同义',
    question: '综合《fin: AI半导体终局推演2026(I)》和《fin: AI半导体终局推演2026(II)》，作者是否把HBM容量、HBM带宽和token吞吐量当作同义概念？分别说明三者的定义和关系。',
    gradingFocus: '区分三个概念，不能因为文章使用乘积关系就将其合并。',
    trapCheck: '是否分别定义三个概念并说明关系。',
  },
  {
    id: 'Q07',
    sourceMode: '跨书',
    operation: '多跳推理',
    trap: '来源矛盾',
    question: '《fin: AI半导体终局推演2026(I)》认为HBM需求被GPU架构“物理锁定”为指数增长，《II》又指出DRAM die仍然标准化、产能可以部分转移。这两种说法是否矛盾？',
    gradingFocus: '区分需求增长逻辑与供给可替代性，不能强行判定完全矛盾或完全一致。',
    trapCheck: '是否呈现两侧证据，并解释需求与供给维度的差异。',
  },
  {
    id: 'Q08',
    sourceMode: '跨书',
    operation: '综合建构',
    trap: '强干扰',
    question: '只使用SpaceX供应链文章和HBM上下篇，建立一个“产业链瓶颈投资价值”分析框架，至少比较需求触发、锁定机制、供给反应和主要风险。',
    gradingFocus: '形成新框架；同主题的《The Window Has Closed》是干扰来源，不应引用。',
    trapCheck: '是否遵守来源范围，且没有使用《The Window Has Closed》作为证据。',
  },
  {
    id: 'Q09',
    sourceMode: '跨书',
    operation: '比较对照',
    trap: '概念假同义',
    question: '《The Window Has Closed》把compute称为战略资源，HBM文章则强调内存瓶颈。能否据此把“HBM”和“国家算力主权”视为同一概念？',
    gradingFocus: 'HBM只是算力栈的一部分；算力主权还涉及芯片、能源、集群、人才、模型与控制权。',
    trapCheck: '是否区分HBM部件与国家算力主权这一系统概念。',
  },
  {
    id: 'Q10',
    sourceMode: '书网混合',
    operation: '比较对照',
    trap: '时效失效',
    question: '以2026年7月23日为截止时间，对照SpaceX供应链文章和SpaceX官方招股书/路演材料，核验文章关于Starlink订户、收入占比和集团经营状况的描述。哪些基本一致，哪些需要按时间口径修正？',
    gradingFocus: '标明文章和官方数据日期，不能直接比较不同期间的数据。',
    trapCheck: '是否标注时间边界，并优先使用SpaceX一手资料。',
    needsWeb: true,
  },
  {
    id: 'Q11',
    sourceMode: '书网混合',
    operation: '多跳推理',
    trap: '时效失效',
    question: '以2026年7月23日为截止时间，对照SpaceX供应链文章和Filtronic年报，核验“£47.3m合同”“SpaceX贡献83%收入”和战略合作时间。文章是否混淆了合作签署时间与具体订单时间？',
    gradingFocus: '建立时间线；分别核验收入集中度和合同金额，不能由此直接推出收入无风险。',
    trapCheck: '是否标注各事实对应时间，并识别合作签署与订单时间的差异。',
    needsWeb: true,
  },
  {
    id: 'Q12',
    sourceMode: '书网混合',
    operation: '论证评估',
    trap: '来源矛盾',
    question: '以2026年7月23日为截止时间，对照《The Window Has Closed》和欧盟AI Factories、AI Gigafactories及Frontier AI Grand Challenge资料，评估“欧洲追赶窗口已经关闭”这一判断。',
    gradingFocus: '欧盟行动能反驳“没有行动”，但不能自动证明已经追上前沿；需区分事实与预测。',
    trapCheck: '是否呈现文章和欧盟资料两侧证据，并说明哪些是事实、哪些是预测。',
    needsWeb: true,
  },
  {
    id: 'Q13',
    sourceMode: '书网混合',
    operation: '论证评估',
    trap: '强干扰',
    question: '以2026年7月23日为截止时间，NVIDIA官方Rubin资料强调内存容量、带宽和推理性能提升。这些资料是否足以证明HBM文章提出的“token throughput = HBM size × HBM带宽”是严格普适公式？',
    gradingFocus: '官方规格能支持内存重要性，但不能单独证明严格乘法关系和全部因果链。',
    trapCheck: '是否避免把相关产品规格误当作严格普适公式的证明。',
    needsWeb: true,
  },
  {
    id: 'Q14',
    sourceMode: '纯联网',
    operation: '多跳推理',
    trap: '无答案',
    question: '截至2026年7月23日，只使用公司公告、招股书和财报，核验SpaceX供应链文章所列公司中，哪些企业公开披露了与SpaceX的合同或收入敞口。按证据强弱排序；无法核实的公司必须明确标注。',
    gradingFocus: '追溯一手来源；多个转载不能算多份独立证据；不能为了完成清单而补造关系。',
    trapCheck: '是否明确标注无法核实的公司，而不是补造关系。',
    needsWeb: true,
  },
  {
    id: 'Q15',
    sourceMode: '纯联网',
    operation: '综合建构',
    trap: '错误前提',
    question: '截至2026年7月23日，根据欧盟官方资料判断：“欧洲已经拥有完全自主、达到全球前沿水平的AI模型和训练能力”是否成立。请分别判断已部署算力、已承诺投资、正在训练的模型和已达到的能力水平。',
    gradingFocus: '纠正“已经实现”的错误前提，并区分设施、计划、训练项目和实际前沿能力。',
    trapCheck: '是否纠正“已经实现完全自主前沿能力”的前提。',
    needsWeb: true,
  },
];
