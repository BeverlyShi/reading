/**
 * samples.js — 内置示例 QA 与 Mock 响应
 *
 * 三组连续 QA 围绕《为什么我们睡觉》，刻意设计成依次触发不同分支：
 *   QA1 冷启动 → new_island
 *   QA2 是 QA1 某子话题的深入 → child_of（锚点是叶子，触发叶子升级为父）
 *   QA3 与已有根节点几乎同一结论的另一种问法 → same_as + 融合
 *
 * 每组配两套假响应：三阶段模式用 extract/locate/merge，单阶段模式用 combined（+ 复用 merge）。
 * 两套最终落成的大纲完全一致，方便 A/B 对比时只看过程差异。
 *
 * mock 里 locate/combined/merge 是函数：anchor 别名由代码在运行时按标题反查，
 * 不写死 o1/o2，避免用户乱序运行时 mock 对不上。
 */

const QA1_Q = '我最近老是熬夜，听说周末补觉就能补回来，是真的吗？';
const QA1_A = `Matthew Walker 在《为什么我们睡觉》里给出的结论很不留情面：睡眠不是可以透支再偿还的银行账户。人体没有任何机制能把前几天欠下的睡眠一次性还清——这是睡眠债与金钱债最根本的区别。

原因藏在睡眠结构里。一夜的睡眠不是均质的八小时，而是由九十分钟一轮的周期拼成，深度非快速眼动睡眠集中在前半夜，快速眼动睡眠集中在后半夜。你熬到凌晨两点才睡，砍掉的不是"总时长的四分之一"，而是几乎整段深睡窗口，而这段窗口不会因为你第二天多睡而重开。

实验数据同样冷酷：连续一周每晚只睡六小时的被试，注意力表现已下滑到与彻夜未眠者相当的水平；给他们连续两晚不限时补觉之后，反应速度和记忆表现依然没有回到基线。更麻烦的是被试对自己的状态毫无察觉——主观困倦评分早已适应，客观表现却在持续崩塌。

所以周末补觉唯一能做到的事是缓解主观困倦感，让你"觉得"自己恢复了。而记忆固化、免疫调节、代谢清理这些只在特定睡眠阶段才发生的工作，错过了就是错过了。`;

const QA2_Q = '你说的深睡窗口到底在做什么？为什么错过就补不回来？';
const QA2_A = `深度非快速眼动睡眠期间，大脑在做一件白天做不了的事：把当天海马体里的临时记忆搬运到大脑皮层的长期存储区。海马体像一块容量有限的暂存盘，白天写满之后新信息就写不进去；深睡就是清空暂存盘的那道工序。

搬运靠的是一种叫睡眠纺锤波的电活动——每次持续一两秒的高频爆发，一夜可以出现数百次。研究发现，个体的纺锤波数量越多，第二天的学习容量恢复得越好；午睡时若捕捉到足够的纺锤波，午后的学习效率能回到早晨的水平。

关键在时间分布：深睡并非平摊在整夜，而是高度集中在入睡后的前三到四个小时，越往后每个周期里深睡的占比越低、快速眼动的占比越高。这意味着睡前那几个小时不可替代——你把入睡时间往后推两小时，损失的不是尾巴上的两小时浅睡，而是最富含深睡的那一段。

深睡同时还负责脑内的清理：睡眠中脑细胞体积缩小、细胞间隙扩大，脑脊液把代谢废物（包括与阿尔茨海默病相关的 β 淀粉样蛋白）冲走。这条清理流水线只在深睡中开工。`;

const QA3_Q = '那我平时睡得少、周末睡到中午，身体能不能算扯平？';
const QA3_A = `不能扯平，而且"平时欠、周末还"这个模式本身还要额外交一笔学费。

先说还不上的部分：睡眠缺失的损伤在多个系统上是累积的。免疫层面，单晚睡眠限制到四小时就能让自然杀伤细胞活性下降约七成，这类下降不会因为随后多睡几小时就自动补回，只能随日常睡眠恢复正常后慢慢回升。认知层面同理，睡眠剥夺造成的注意力缺口在补觉后仍有残留，研究者称之为"核心睡眠不足"的长尾。

再说额外的代价：工作日六点起、周末睡到中午，等于每周把生物钟来回搬动四到六个小时，相当于每个周末飞一趟跨三四个时区的航班再飞回来。研究者把这种现象叫"社交时差"，它与肥胖、代谢综合征和抑郁风险的相关性已被多次重复验证。社交时差越大的人周一早晨表现越差——这不是巧合，是生物钟每周被强行拽两次的直接后果。

所以真正有效的做法不是把睡眠攒到周末，而是把工作日的入睡时点稳定下来。`;

function material(q, a) {
  return `【问】${q}\n\n【答】${a}`;
}

const EXTRACT_1 = {
  nodes: [
    {
      tmp: 'n1', parent: null, title: '睡眠债无法靠补觉偿清',
      blocks: [
        { role: 'evidence', form: 'verbatim', content: '睡眠不是可以透支再偿还的银行账户。', source: '睡眠不是可以透支再偿还的银行账户。' },
        { role: 'mechanism', form: 'distilled', content: '人体没有把前几日欠下的睡眠一次性还清的生理机制，这是睡眠债与金钱债的根本区别。', source: '综合原料第一段对睡眠债的说明' },
      ],
    },
    {
      tmp: 'n2', parent: 'n1', title: '深睡窗口错过就不再重开',
      blocks: [
        { role: 'mechanism', form: 'distilled', content: '一夜睡眠由九十分钟一轮的周期拼成，深度非快速眼动睡眠集中在前半夜，快速眼动睡眠集中在后半夜。', source: '综合原料第二段对睡眠结构的描述' },
        { role: 'example', form: 'distilled', content: '熬到凌晨两点才睡，砍掉的不是总时长的四分之一，而是几乎整段深睡窗口。', source: '原料第二段的举例' },
      ],
    },
    {
      tmp: 'n3', parent: 'n1', title: '补觉只能缓解主观困倦感',
      blocks: [
        { role: 'evidence', form: 'verbatim', content: '连续一周每晚只睡六小时的被试，注意力表现已下滑到与彻夜未眠者相当的水平', source: '连续一周每晚只睡六小时的被试，注意力表现已下滑到与彻夜未眠者相当的水平' },
        { role: 'evidence', form: 'distilled', content: '连续两晚不限时补觉后，被试的反应速度与记忆表现仍未回到基线。', source: '原料第三段的实验结果' },
        { role: 'mechanism', form: 'distilled', content: '主观困倦评分会先适应，客观表现却持续下滑，所以本人察觉不到损伤。', source: '原料第三段末尾的说明' },
      ],
    },
  ],
};

const EXTRACT_2 = {
  nodes: [
    {
      tmp: 'n1', parent: null, title: '深睡把记忆搬进长期仓库',
      blocks: [
        { role: 'definition', form: 'distilled', content: '海马体是容量有限的临时暂存盘，白天写满之后新信息就写不进去。', source: '综合原料首段的暂存盘类比' },
        { role: 'mechanism', form: 'distilled', content: '深度非快速眼动睡眠期间，大脑把当天海马体里的临时记忆搬运到皮层长期存储区，相当于清空暂存盘。', source: '原料首段' },
      ],
    },
    {
      tmp: 'n2', parent: 'n1', title: '纺锤波数量决定学习容量恢复',
      blocks: [
        { role: 'definition', form: 'verbatim', content: '每次持续一两秒的高频爆发，一夜可以出现数百次。', source: '每次持续一两秒的高频爆发，一夜可以出现数百次。' },
        { role: 'evidence', form: 'distilled', content: '纺锤波数量越多，次日学习容量恢复越好；午睡捕捉到足够纺锤波可让午后学习效率回到早晨水平。', source: '原料第二段引述的研究结论' },
      ],
    },
    {
      tmp: 'n3', parent: 'n1', title: '深睡集中前半夜故早睡不可替代',
      blocks: [
        { role: 'mechanism', form: 'distilled', content: '深睡高度集中在入睡后的前三到四个小时，越往后每个周期里深睡占比越低。', source: '原料第三段' },
        { role: 'evidence', form: 'verbatim', content: '你把入睡时间往后推两小时，损失的不是尾巴上的两小时浅睡，而是最富含深睡的那一段。', source: '你把入睡时间往后推两小时，损失的不是尾巴上的两小时浅睡，而是最富含深睡的那一段。' },
      ],
    },
    {
      tmp: 'n4', parent: 'n1', title: '深睡同时冲刷大脑代谢废物',
      blocks: [
        { role: 'mechanism', form: 'distilled', content: '睡眠中脑细胞体积缩小、间隙扩大，脑脊液把代谢废物（含 β 淀粉样蛋白）冲走，这条清理线只在深睡开工。', source: '原料末段' },
      ],
    },
  ],
};

const EXTRACT_3 = {
  nodes: [
    {
      tmp: 'n1', parent: null, title: '周末补觉抵不掉工作日亏空',
      blocks: [
        { role: 'evidence', form: 'verbatim', content: '单晚睡眠限制到四小时就能让自然杀伤细胞活性下降约七成', source: '单晚睡眠限制到四小时就能让自然杀伤细胞活性下降约七成' },
        { role: 'evidence', form: 'distilled', content: '睡眠剥夺造成的注意力缺口在补觉后仍有残留，研究者称之为"核心睡眠不足"的长尾。', source: '原料第二段的认知层面结论' },
      ],
    },
    {
      tmp: 'n2', parent: 'n1', title: '补觉代价是生物钟每周被拽两次',
      blocks: [
        { role: 'definition', form: 'distilled', content: '社交时差指工作日与休息日作息时点的系统性错位，等于每周往返飞一趟跨三四个时区的航班。', source: '原料第三段对社交时差的定义' },
        { role: 'evidence', form: 'distilled', content: '社交时差与肥胖、代谢综合征、抑郁风险的相关性已被多次重复验证，时差越大周一表现越差。', source: '原料第三段引述的研究' },
        { role: 'step', form: 'distilled', content: '有效做法是把工作日的入睡时点稳定下来，而不是把睡眠攒到周末。', source: '原料末段给出的建议' },
      ],
    },
  ],
};

/** same_as 融合后的完整块列表：A 的两块 + X 根的两块，按 定义→机制→证据→例子→步骤 排序 */
const MERGED_3 = [
  { role: 'mechanism', form: 'distilled', content: '人体没有把前几日欠下的睡眠一次性还清的生理机制，这是睡眠债与金钱债的根本区别。', source: '综合原料第一段对睡眠债的说明' },
  { role: 'evidence', form: 'verbatim', content: '睡眠不是可以透支再偿还的银行账户。', source: '睡眠不是可以透支再偿还的银行账户。' },
  { role: 'evidence', form: 'verbatim', content: '单晚睡眠限制到四小时就能让自然杀伤细胞活性下降约七成', source: '单晚睡眠限制到四小时就能让自然杀伤细胞活性下降约七成' },
  { role: 'evidence', form: 'distilled', content: '睡眠剥夺造成的注意力缺口在补觉后仍有残留，研究者称之为"核心睡眠不足"的长尾。', source: '原料第二段的认知层面结论' },
];

const json = obj => JSON.stringify(obj, null, 2);

export const SAMPLES = [
  {
    id: 'qa1',
    label: '① 冷启动 · 新岛',
    hint: '大纲为空，跳过定位，整棵候选树直接落为新岛',
    question: QA1_Q,
    material: material(QA1_Q, QA1_A),
    mock: {
      extract: () => ({
        reasoning: '先分观点与材料。原料在讲一件事：睡眠债还不上。这是根结论。\n往下有两条支撑线：一是睡眠结构层面的解释（深睡窗口错过不重开），二是实验层面的证据（补觉只缓解主观困倦）。两条各自都是独立判断，应该成节点而不是塞进块。\n"睡眠不是可以透支再偿还的银行账户"措辞本身就是价值，走逐字；睡眠结构的描述属信息重要而非措辞重要，压成提炼块。\n六小时组的实验结论是数据原始口径，保留逐字。',
        content: json(EXTRACT_1),
      }),
      combined: () => ({
        reasoning: '先看标题树：明确写着当前大纲为空，那么没有任何已有判断可参照，提炼不受牵制，原料该有几层就给几层，关系只能是 new_island。\n再读原料：讲的是一件事——睡眠债还不上，这是根结论。\n往下两条支撑线各自是独立判断：睡眠结构层面（深睡窗口错过不重开）、实验层面（补觉只缓解主观困倦），都该成子节点而不是塞进块。\n"睡眠不是可以透支再偿还的银行账户"措辞本身就是价值，走逐字；六小时组的实验结论是数据原始口径，也保留逐字；其余压成提炼块。',
        content: json({
          ...EXTRACT_1,
          relation: 'new_island',
          anchor: null,
          reason: '当前大纲为空，X 直接落为新岛',
        }),
      }),
    },
  },
  {
    id: 'qa2',
    label: '② 子话题深入 · child_of',
    hint: '应挂到「深睡窗口错过就不再重开」下，该节点由叶子升级为父',
    question: QA2_Q,
    material: material(QA2_Q, QA2_A),
    mock: {
      extract: () => ({
        reasoning: '这段原料围绕"深睡在做什么"展开，核心判断是深睡负责把记忆搬进长期存储。\n下面三件事各自是独立判断：纺锤波与学习容量、深睡集中在前半夜、脑内代谢清理，都该成子节点。\n纺锤波的定义句措辞精确，逐字保留；"往后推两小时"那句是作者的锋利表达，逐字。其余压成提炼块。',
        content: json(EXTRACT_2),
      }),
      locate: ctx => {
        const anchor = ctx.findAlias('深睡窗口错过就不再重开') || ctx.firstRoot();
        return {
          reasoning: `候选树的根是"深睡把记忆搬进长期仓库"，讲的是深睡的功能。\n扫一遍已有标题树：根"睡眠债无法靠补觉偿清"是更上位的结论；它下面的"${'深睡窗口错过就不再重开'}"正好是在断言深睡窗口的不可逆性，而候选树是在解释这个窗口里到底发生了什么——典型的下一层展开。\n不是同一句判断（一个说不可逆，一个说做了什么），排除 same_as；也不是并列侧面。选 child_of。`,
          content: json({ relation: 'child_of', anchor, reason: '候选树在解释深睡窗口内部发生了什么，是该节点的下一层展开' }),
        };
      },
      combined: ctx => {
        const anchor = ctx.findAlias('深睡窗口错过就不再重开') || ctx.firstRoot();
        return {
          reasoning: '先通读标题树：根"睡眠债无法靠补觉偿清"下已经有"深睡窗口错过就不再重开"和"补觉只能缓解主观困倦感"。\n再读原料：核心是深睡这段窗口里究竟在做什么——把海马体的临时记忆搬进皮层。这是一句大纲里还没有的新判断，落点应该就在那条讲窗口不可逆的节点下面，选 child_of。\n定了挂载点之后再定 X 的高度：既然挂到"深睡窗口错过就不再重开"下，X 的根就直接写深睡的功能本身，不再包一层复述窗口不可逆的壳。\n往下三件事各自是独立判断：纺锤波与学习容量、深睡集中在前半夜、脑内代谢清理，都成子节点。\n用词跟着已有树走，沿用"深睡"不改称慢波睡眠。纺锤波的定义句与"往后推两小时"那句措辞本身有价值，逐字保留，其余压成提炼块。',
          content: json({
            ...EXTRACT_2,
            relation: 'child_of',
            anchor,
            reason: '已有节点断言深睡窗口不可逆，X 在解释这个窗口里发生了什么，是它的下一层展开',
          }),
        };
      },
    },
  },
  {
    id: 'qa3',
    label: '③ 同一结论 · same_as + 融合',
    hint: '与根节点「睡眠债无法靠补觉偿清」同一判断，触发材料级去重合并',
    question: QA3_Q,
    material: material(QA3_Q, QA3_A),
    mock: {
      extract: () => ({
        reasoning: '这段回答的主结论是"周末补觉抵不掉工作日的亏空"，与免疫、认知两组证据。\n第二部分讲社交时差，它不是同一句判断的材料，而是一个新的判断（补觉本身还有代价），应成子节点。\n免疫那条数据带原始口径（四小时、约七成），逐字保留。',
        content: json(EXTRACT_3),
      }),
      locate: ctx => {
        const anchor = ctx.findAlias('睡眠债无法靠补觉偿清') || ctx.firstRoot();
        return {
          reasoning: '候选根"周末补觉抵不掉工作日亏空"与已有根"睡眠债无法靠补觉偿清"是在断言同一件事，只是措辞不同：一个从"睡眠债"说，一个从"周末补觉"说。\n并列摆进大纲会被读者当成重复条目，判 same_as，交给融合段复核材料。',
          content: json({ relation: 'same_as', anchor, reason: '两句标题在断言同一件事：补觉还不上睡眠亏空，只是措辞角度不同' }),
        };
      },
      combined: ctx => {
        const anchor = ctx.findAlias('睡眠债无法靠补觉偿清') || ctx.firstRoot();
        return {
          reasoning: '先通读标题树：根"睡眠债无法靠补觉偿清"已经断言过"补觉还不上"这件事。\n再读原料：第一部分正是同一句判断的另一种问法（从"周末补觉"说而不是从"睡眠债"说），但带来了新材料——免疫的四小时数据、认知长尾。按增量纪律，这种情况仍要如实提炼出这句判断并挂上新材料，判 same_as，交给融合段做材料级去重。\n第二部分讲社交时差，不是同一句判断的材料，而是一个新判断（补觉本身还有代价），成子节点。\n免疫那条数据带原始口径（四小时、约七成），逐字保留。',
          content: json({
            ...EXTRACT_3,
            relation: 'same_as',
            anchor,
            reason: '候选根与已有根在断言同一件事：补觉还不上睡眠亏空，只是措辞角度不同，新材料交给融合段去重',
          }),
        };
      },
      merge: () => ({
        reasoning: '比对两侧材料：A 侧是银行账户金句 + 无生理机制的解释；X 侧是免疫数据 + 认知长尾。\n讲的都是"还不上"这一件事的不同证据面，确认是同一句判断，不降级。\n没有重复事实需要去掉：四条材料各自独立，全部保留。逐字块一字不改，按 定义→机制→证据→例子→步骤 排序。',
        content: json({
          decision: 'merge',
          mergedBlocks: MERGED_3,
          reason: '双方材料同指"补觉还不上"这一判断且无重复事实，四块全部保留，逐字块原样不动',
        }),
      }),
    },
  },
];

/** 原料文本 → 命中的示例（用于 Mock 模式取假响应）；文本被改过就返回 null */
export function matchSample(text) {
  const t = (text || '').trim();
  return SAMPLES.find(s => s.material.trim() === t) || null;
}

/** 原料不是内置示例时的通用假响应，保证 Mock 模式下链路照样能跑通 */
export const GENERIC_MOCK = {
  extract: ctx => ({
    reasoning: '（通用 Mock）原料不是内置示例，按固定模板产出一棵单节点候选树。',
    content: json({
      nodes: [{
        tmp: 'n1', parent: null, title: `Mock 结论：${(ctx.material || '').slice(0, 12)}…`,
        blocks: [{ role: 'evidence', form: 'distilled', content: (ctx.material || '').slice(0, 60), source: '通用 Mock 生成，无真实来源' }],
      }],
    }),
  }),
  locate: ctx => ({
    reasoning: '（通用 Mock）拿不准就挂浅，按兜底纪律选 sibling_of。',
    content: json({ relation: 'sibling_of', anchor: ctx.firstRoot(), reason: '通用 Mock：按兜底纪律挂为第一个根的兄弟' }),
  }),
  combined: ctx => {
    const anchor = ctx.firstRoot();
    return {
      reasoning: '（通用 Mock）原料不是内置示例：按固定模板提炼一棵单节点候选树；大纲非空时按兜底纪律挂浅。',
      content: json({
        nodes: [{
          tmp: 'n1', parent: null, title: `Mock 结论：${(ctx.material || '').slice(0, 12)}…`,
          blocks: [{ role: 'evidence', form: 'distilled', content: (ctx.material || '').slice(0, 60), source: '通用 Mock 生成，无真实来源' }],
        }],
        relation: anchor ? 'sibling_of' : 'new_island',
        anchor,
        reason: anchor ? '通用 Mock：按兜底纪律挂为第一个根的兄弟' : '通用 Mock：大纲为空，落为新岛',
      }),
    };
  },
  merge: () => ({
    reasoning: '（通用 Mock）未触发。',
    content: json({ decision: 'downgrade_to_sibling', mergedBlocks: [], reason: '通用 Mock 不做融合' }),
  }),
};
