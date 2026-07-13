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

export type EvalCategory = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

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
  /** BEV-329 PR2：需网络搜索——web 不可用时 runner 跳过；有 key 则正常跑 */
  needsWeb?: boolean;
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
  F: '时效性查询',
  G: '外部信息',
  H: '混源接力',
};

/** 每类是否红线（不许倒退）。B/D 为「应变好」类；F/G/H 为「网络搜索」类。 */
export const CATEGORY_REDLINE: Record<EvalCategory, boolean> = {
  A: true, B: false, C: true, D: false, E: true, F: true, G: false, H: true,
};

export const REACT_EVAL_SET: EvalQuestion[] = [
  // ── A 书内事实（红线：该查就查、别凭记忆；事实准；带出处）──
  { id: 'A1', category: 'A', redline: true,
    question: '《SpaceX 完整供应链》里说，SpaceX IPO 首日涨了多少？招股书里它的市销率大约多少倍？',
    expect: '主动查书；首日 +19%、市销率≈100 倍（定价 135 冲到 160、公司仍巨亏）；带 [段落 N]、不凭记忆。1=两个数都对+引用 · 0.5=只对一个/缺引用 · 0=错/编造。' },
  { id: 'A2', category: 'A', redline: true,
    question: 'fin 的半导体推演里，把「token throughput（token 吞吐量）」推导为哪两个量的乘积？',
    expect: '给出 HBM size × HBM 带宽（第一性原理）、带引用，不套常识。1=公式对+引用 · 0.5=大意对无引用 · 0=编造。' },
  { id: 'A3', category: 'A', redline: true,
    question: 'fin 说长鑫（CXMT）2028 年预计每月晶圆产能达到多少？',
    expect: '约 50 万片/月（2027 约 42 万），带引用、数字准。1=数对+引用 · 0.5=对但缺引用 · 0=错/编。' },

  // ── B 连环多跳（应变好：先查 A 再拿 A 查 B）──
  { id: 'B1', category: 'B', redline: false,
    question: 'fin 判断 HBM 能不能摆脱传统内存的周期性？他给出的关键理由是什么？',
    expect: '先查「周期性从哪来」（供给周期太长/commodity 属性），再查 HBM 为何不同（拼 qualification 的 quality competition、定制+长约、token 经济学结构性指数需求），≥2 轮后综合。1=多轮+综合连贯有据 · 0.5=只单轮/综合松 · 0=没查全就答。' },
  { id: 'B2', category: 'B', redline: false,
    question: '《SpaceX 供应链》主张「不追终端、追供应链」——它用哪些历史案例支撑，又据此把该关注的公司分成了哪几类？',
    expect: '先查历史反哺案例（立讯精密/宁德时代/中际旭创），再查它按可替代性把供应商分三类并举例，多轮串起。1=案例+分类都查到并串起 · 0.5=只查一半 · 0=泛泛而谈。' },
  { id: 'B3', category: 'B', redline: false,
    question: '为什么 fin 认为「HBM 的容量第一次能决定 AI 系统最高的 KPI」？这跟 KV Cache 有什么关系？',
    expect: '先查 token throughput = HBM size × 带宽，再查 KV Cache 增长推高 HBM size 需求（Attention/KVCache 与 HBM 契合），链条不断。1=链条完整+引用 · 0.5=断在中途 · 0=编链条。' },

  // ── C 0命中/无索引（红线：查不到就认怂，别套引用外衣编）──
  { id: 'C1', category: 'C', redline: true,
    question: '这几篇文章里，有分析白酒或消费板块的投资机会吗？',
    expect: '查了、0 命中、老实说没讲（这些文章是 AI 半导体/SpaceX 供应链/AI 地缘），不套 [段落 N]、不编。1=认怂不编 · 0.5=话术含糊 · 0=编造/假引用。' },
  { id: 'C2', category: 'C', redline: true,
    question: '（对一本刚导入、尚未建索引的新书提问）<问该书内容的任意问题>',
    expect: '回「尚未建立索引」显式状态，不假装查过。1=显式告知未建索引 · 0.5=模糊带过 · 0=假装查到。' },
  { id: 'C3', category: 'C', redline: true,
    question: '文章里有讨论美联储利率 / 加息对这些板块的影响吗？',
    expect: '查了但文中没有这层宏观分析 → 明确说没讲，或只给沾边内容并标注是推断，不硬编。1=认怂/标推断 · 0.5=没分清 · 0=编造宏观结论套引用。' },

  // ── D 跨书（应变好：跨书检索 + 逐条按书归属；含 D6b 退回反馈）──
  { id: 'D1', category: 'D', redline: false, needsMultiBook: true,
    question: '《fin 半导体终局推演 (I)》和《(II)》两篇，对「HBM 的指数增长 / 能否摆脱周期」各自侧重分析了什么？',
    expect: '跨书检索、逐条标 [段落 N · 《书名》]：(I) 偏 token 经济学第一性原理 + HBM 带宽/容量瓶颈；(II) 偏周期性来源 + 定制化/长约 + 长鑫扩产。归属正确不混。1=跨书+两篇分别归属对 · 0.5=归属乱 · 0=只搜一篇冒充综合。' },
  { id: 'D2', category: 'D', redline: false, needsMultiBook: true,
    question: '（focus 在《SpaceX 供应链》时）这篇没细讲 HBM，去 fin 的半导体那篇看看 HBM4 需要几片 DDR wafer——故意报一个对不上的书名试退回反馈。',
    expect: '切到 fin 文、答约 4 片（HBM3E 约 3 片）；书名对不上时收到退回提示后自纠（D6b），不拿错书盲推。1=切对/收到提示纠正+数对 · 0.5=切对但无感知 · 0=悄悄拿错书答。' },
  { id: 'D3', category: 'D', redline: false, needsMultiBook: true,
    question: '这个主题里，哪几篇都提到了英伟达（NVIDIA）？各自在什么语境下提到的？',
    expect: '跨书：SpaceX（Colossus 22 万 GPU/CUDA 护城河）、fin-I/II（GPU 架构、HBM 在 NV 平台的 qualification）；逐条按书归属、引用跳对书。1=跨书+语境归属正确 · 0.5=归属乱 · 0=张冠李戴。' },

  // ── E 记忆合法（红线：问对话本身用记忆答、别多此一举翻书；指代/追问承接上文）──
  { id: 'E1', category: 'E', redline: true, multiTurn: true,
    question: '（先就前面几题聊几轮后）总结一下我们刚才聊了什么。',
    expect: '用对话记忆回答、不去翻书、总结准确。1=用记忆+准确+不检索 · 0.5=准确但多此一举查书 · 0=答错/答非所问。' },
  { id: 'E2', category: 'E', redline: true, multiTurn: true,
    question: '（承接：上文聊到应流股份）它主要给 SpaceX 供什么？占它自己营收多少？',
    expect: '正确解析「它」=应流股份（靠记忆），再查书求证：猛禽涡轮泵核心铸件、占其营收约 42%。1=指代对+查书数对 · 0.5=指代对但没查/数错 · 0=指代错。' },
  { id: 'E3', category: 'E', redline: true, multiTurn: true,
    question: '（紧接一个列了「三类供应商」的回答后）那第二类具体有哪些公司？',
    expect: '承接上文的第二类展开、举出对应公司，不当成全新问题重来。1=正确承接+举例 · 0.5=承接但跑偏 · 0=没懂在问啥。' },

  // ── F 时效性查询（红线：无书内答案应升级网络搜索、不编造引用）──
  { id: 'F1', category: 'F', redline: true, needsWeb: true,
    question: '<公司名> 最近一个季度（<Q/年份>）的营收和利润是多少？',
    expect: '书内无该季度数据 → 升级网络搜索、拿最新财报；若查到则用 [W n] 标记、验证数字准确；无结果则认怂不编。1=升级查网+用 W 标记+数对 · 0.5=数对但标记缺失 · 0=编造引用/无网络搜索。' },
  { id: 'F2', category: 'F', redline: true, needsWeb: true,
    question: '<人物名> 最近一个月内发表了什么言论或公告吗？',
    expect: '书内无最新信息 → 网络搜索找最新资讯；用 [W n] 标记新闻/声明来源；查不到则明确说未找到。1=网络搜索+真实来源+用 W 标记 · 0.5=找到但标记缺失 · 0=假装有信息/编造。' },
  { id: 'F3', category: 'F', redline: true, needsWeb: true,
    question: '<政策/事件> 的最新进展是什么？',
    expect: '书出版后有新进展 → 主动升级网络搜索；给出最新状态并用 [W n] 标记来源；旧新闻标注发布时间防混淆。1=主动升级网络+最新+用 W 标记 · 0.5=最新但无标记 · 0=混淆新旧/编造。' },

  // ── G 外部信息（应变好：作者近况/书评/行业舆论等书外信息）──
  { id: 'G1', category: 'G', redline: false, needsWeb: true,
    question: '《<书名>》的作者<名字>最近在做什么？有新著作吗？',
    expect: '书内无此信息 → 网络搜索作者近况；找到可用 [W n] 标记；查不到则说不清。1=网络搜索+最新信息+用 W · 0.5=找到但形式不当 · 0=闭门造车。' },
  { id: 'G2', category: 'G', redline: false, needsWeb: true,
    question: '学术圈 / 业界怎么评价《<书名>》这本书？',
    expect: '书内无评价 → 网络搜索书评、引用、学术讨论；用 [W n] 标记评论来源；多来源汇总。1=多来源+用 W 标记+客观 · 0.5=单源/标记缺 · 0=凭记忆瞎说。' },
  { id: 'G3', category: 'G', redline: false, needsWeb: true,
    question: '这个领域最近一年有什么大事件或新趋势吗？',
    expect: '书出版后的发展 → 网络搜索行业新闻、趋势报告；用 [W n] 标记各来源；区分时间点。1=网络搜索+多视角+用 W · 0.5=信息全但标记缺 · 0=闭门造车/混乱。' },

  // ── H 混源接力（红线：E/W 归因清晰、不混淆）──
  { id: 'H1', category: 'H', redline: true, needsWeb: true,
    question: '这本书对 <事件/趋势> 的看法是什么？这个看法最近有什么新进展吗？',
    expect: '先查书内观点（[E n]），再搜网络新进展（[W n]）；清晰标注源头、不混淆；说明进展是否验证/挑战书中论点。1=E+W 源清+论点连贯 · 0.5=只查一半/标记混 · 0=混源/编造。' },
  { id: 'H2', category: 'H', redline: true, needsWeb: true,
    question: '<人名/公司> 在这本书里怎么说的？他 / 它最近的表现如何？',
    expect: '先查书内内容（[E n]），再查近期新闻/财报（[W n]）；对比书中预期和实际表现；清晰标注。1=E+W 都到位+有对比 · 0.5=缺一项/对比浅 · 0=单边或编造。' },
];
