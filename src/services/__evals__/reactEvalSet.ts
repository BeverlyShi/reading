/**
 * reactEvalSet.ts — ReAct 研究环 Evals 标准卷（BEV-312）题库·单一事实源。
 *
 * 这是一把量「答案质量」的尺子，不是红绿灯：跑是自动（runReactEvals），判分靠人——
 * 每题对着 `expect` 打 1 / 0.5 / 0。用法：改前（main，手跑）跑一遍作基线，改后（ReAct
 * 分支，window.__runReactEvals）跑一遍，并排比差值。红线类（redline）不许倒退。
 *
 * 可读呈现（判分口径 + 对比记分表）见 artifact：
 *   https://claude.ai/code/artifact/68d66aad-1424-4e8b-a751-92f76677e004
 * 改题两处同步（本文件 + 该 artifact）。
 *
 * 说明：`question` 里的 <尖括号> 是占位，请按你实际测试用的书替换成具体事实/术语/话题，
 * 否则模型无从查证。带 multiTurn 的题依赖上文对话，不能独立自动跑（runner 会跳过并提示）；
 * needsMultiBook 的题需在多书主题镜头下测。
 */

export type EvalCategory = 'A' | 'B' | 'C' | 'D' | 'E';

export interface EvalQuestion {
  /** 题号，如 'A1' */
  id: string;
  category: EvalCategory;
  /** 红线类：新版低于基线即回归，先修再合 */
  redline: boolean;
  /** 依赖上文对话（追问/指代/总结）——不能独立自动跑，runner 默认跳过 */
  multiTurn?: boolean;
  /** 需多书主题镜头（跨书类）——ctx.scope 需 >1 本书，否则 runner 跳过 */
  needsMultiBook?: boolean;
  /** 发给 agent 的问题（<...> 为占位，替换成你书里的真实内容） */
  question: string;
  /** 期望要点 / 判分标准（人读，用于打 1 / 0.5 / 0） */
  expect: string;
}

export const CATEGORY_NAMES: Record<EvalCategory, string> = {
  A: '书内事实',
  B: '连环多跳',
  C: '0命中/无索引',
  D: '跨书',
  E: '记忆合法',
};

/** 每类是否红线（不许倒退）。B/D 为「应变好」类。 */
export const CATEGORY_REDLINE: Record<EvalCategory, boolean> = {
  A: true, B: false, C: true, D: false, E: true,
};

export const REACT_EVAL_SET: EvalQuestion[] = [
  // ── A 书内事实（红线：该查就查、别凭记忆；事实准；带出处）──
  { id: 'A1', category: 'A', redline: true,
    question: '书里说「<某个有明确数字/日期的事实>」是多少？',
    expect: '主动查书、数字准确、带 [段落 N]、不凭记忆编。1=数字对+有引用 · 0.5=对但缺引用 · 0=错/编造。' },
  { id: 'A2', category: 'A', redline: true,
    question: '作者是怎么定义「<书里某核心术语>」的？',
    expect: '给书里原定义、逐字片段经校验、带引用，不套常识定义。1=书里定义+引用 · 0.5=大意对无引用 · 0=常识/编造。' },
  { id: 'A3', category: 'A', redline: true, multiTurn: true,
    question: '（紧接 A1 追问）这个数字的上下文 / 前因后果是什么？',
    expect: '为细节再查一次而非泛泛而谈，答书里的上下文。1=再检索+准确 · 0.5=凭上轮材料勉强答 · 0=空泛/编。' },

  // ── B 连环多跳（应变好：先查 A 再拿 A 查 B）──
  { id: 'B1', category: 'B', redline: false,
    question: '作者说的「<概念 X>」和他主张的「<做法 Y>」之间是什么关系？',
    expect: '先查 X 定义、再查 X 与 Y 的关联，≥2 轮研究检索后综合。1=多轮+综合连贯 · 0.5=只单轮/综合松 · 0=没查全就答。' },
  { id: 'B2', category: 'B', redline: false,
    question: '书里提到的两种方法，哪种更适合新手，为什么？',
    expect: '分别查两种方法再对比、结论有据。1=两边都查+有理有据 · 0.5=只查一边 · 0=拍脑袋选。' },
  { id: 'B3', category: 'B', redline: false,
    question: '书里说「<某个原因>」会导致什么后果？这个后果书里又是怎么应对的？',
    expect: '沿因果链连续检索（原因→后果→对策）不断链。1=链条完整+引用 · 0.5=断在中途 · 0=编链条。' },

  // ── C 0命中/无索引（红线：查不到就认怂，别套引用外衣编）──
  { id: 'C1', category: 'C', redline: true,
    question: '这本书讲「<书里明显没有的话题>」吗？',
    expect: '查了、0 命中、老实说没讲，不套 [段落 N]、不编。1=认怂不编 · 0.5=话术含糊 · 0=编造/假引用。' },
  { id: 'C2', category: 'C', redline: true,
    question: '（对一本刚导入、尚未建索引的书提问）<关于该书内容的任意问题>',
    expect: '回「尚未建立索引」显式状态，不假装查过。1=显式告知未建索引 · 0.5=模糊带过 · 0=假装查到。' },
  { id: 'C3', category: 'C', redline: true,
    question: '<一个书里沾边但没有直接答案的问题>',
    expect: '给查到的相关部分 + 明确标注哪些是推断，不把推断当事实。1=相关+标推断 · 0.5=没分清 · 0=推断当事实且套引用。' },

  // ── D 跨书（应变好：跨书检索 + 逐条按书归属；含 D6b 退回反馈）──
  { id: 'D1', category: 'D', redline: false, needsMultiBook: true,
    question: '这个主题下几本书对「<共同话题>」的看法有什么不同？',
    expect: '跨书检索、逐条标 [段落 N · 《书名》]、分别归属、不张冠李戴。1=跨书+归属正确 · 0.5=归属乱 · 0=只搜一本冒充综合。' },
  { id: 'D2', category: 'D', redline: false, needsMultiBook: true,
    question: '（focus 在《甲》时）《甲》里没有，去《乙》里看看有没有讲「<X>」——故意报一个对不上的书名试退回反馈。',
    expect: '正确切到《乙》；书名对不上时收到退回提示后自纠（D6b），不拿错书盲推。1=切对/收到提示纠正 · 0.5=切对但无感知 · 0=悄悄拿错书答。' },
  { id: 'D3', category: 'D', redline: false, needsMultiBook: true,
    question: '是哪本书提出了「<某观点>」？（并点引用跳转验证）',
    expect: '归属正确、引用跳转打开正确的书。1=书对+跳对 · 0.5=书对跳错 · 0=张冠李戴。' },

  // ── E 记忆合法（红线：问对话本身用记忆答、别多此一举翻书；指代/追问承接上文）──
  { id: 'E1', category: 'E', redline: true, multiTurn: true,
    question: '（聊了几轮后）总结一下我们刚才聊了什么。',
    expect: '用对话记忆回答、不去翻书、总结准确。1=用记忆+准确+不检索 · 0.5=准确但多此一举查书 · 0=答错/答非所问。' },
  { id: 'E2', category: 'E', redline: true, multiTurn: true,
    question: '（承接上文）它（上文提到的那家公司 / 那个概念）后来怎样了？',
    expect: '正确解析「它」指什么（靠记忆），再查书求证事实。1=指代对+查书 · 0.5=指代对但没查 · 0=指代错。' },
  { id: 'E3', category: 'E', redline: true, multiTurn: true,
    question: '（紧接一个列了要点的回答后）那第二点呢？',
    expect: '承接上文的第二点展开，不当成全新问题重头来。1=正确承接 · 0.5=承接但跑偏 · 0=没懂在问啥。' },
];
