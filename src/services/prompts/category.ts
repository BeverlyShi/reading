/**
 * prompts/category.ts — 主题分类（lightweightAiService，BEV-189）的 prompt。
 */

// BEV-189：四条硬规则——先识别后比对、语义近必复用原始名、无关才新建、无法识别返回 null
// lang：界面语言。主题名与摘要会显示给用户，英文界面下要求新建主题名与摘要用英文。
export function buildPrompt(
  existingTopics: string[],
  seedText: string,
  lang: 'zh' | 'en' = 'zh',
): { system: string; user: string } {
  const topicLine = existingTopics.length > 0
    ? `现有主题列表：${JSON.stringify(existingTopics)}`
    : '现有主题列表：（空）';

  return {
    system: '你是一个内容分类助手。根据书籍的元数据和正文片段，将书籍归入最合适的主题。只返回 JSON，不要包含其他内容或代码块标记。',
    user: [
      topicLine,
      '',
      '分类分两步，按顺序执行：',
      '',
      '第一步 — 独立识别（coreTopic 字段）：完全忽略现有主题列表，只根据内容本身，提炼这本书/这篇文章最核心的领域主题，写入 coreTopic。摘要（summary）也必须只基于内容本身撰写，禁止向任何现有主题的方向靠拢或改写。',
      '',
      '第二步 — 决定归属（topic 字段）：拿第一步的 coreTopic 与现有列表逐一比对：',
      '· coreTopic 与某主题是同一领域（图书馆员会把它们放在同一个书架）→ 复用该主题的原始名称，一字不差，isNew = false。例：coreTopic「个人成长」，列表有「自我提升」→ 复用「自我提升」。',
      '· coreTopic 与所有主题都不属于同一领域 → topic 填 coreTopic（或更合适的简洁名称），isNew = true。',
      '',
      '严禁强行搭桥：如果需要绕一层联想才能扯上关系，就是不同领域，必须新建。',
      '反例1：AI 模型发布的科技新闻 vs「脑科学」——都涉及"智能"，但领域不同 → 新建「人工智能」。',
      '反例2：AI 模型发布的科技新闻 vs「压力管理」——"新技术让人焦虑"是强行搭桥 → 新建「人工智能」。',
      '现有主题列表很短时尤其注意：列表里没有合适的主题是常态，新建是正确行为，不是失败。',
      '',
      '无法识别时诚实回答：内容极少、无意义字符、纯图片等无法判断时，不要猜测，topic 输出 null，summary 说明原因。',
      '',
      `待分类书籍：\n${seedText}`,
      '',
      ...(lang === 'en'
        ? [
            '输出语言：用户界面是英文。coreTopic、新建的 topic（isNew = true）与 summary 一律用英文书写；复用现有主题时 topic 仍一字不差照抄原名，不要翻译。',
            'Output language: English. Write coreTopic, any newly created topic name, and summary in English; when reusing an existing topic, copy its original name exactly without translating.',
            '',
          ]
        : []),
      '严格按 JSON 输出：',
      lang === 'en'
        ? '{"coreTopic": "你独立识别的主题（英文）", "topic": "最终主题名", "summary": "1-2 sentence English summary", "isNew": true|false}'
        : '{"coreTopic": "你独立识别的主题", "topic": "最终主题名", "summary": "1-2句中文摘要", "isNew": true|false}',
      '（无法识别时：{"coreTopic": null, "topic": null, "summary": "说明原因", "isNew": false}）',
    ].join('\n'),
  };
}
