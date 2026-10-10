/**
 * prompts/coverageBooks.ts — 整书覆盖检索（search/coverageBooks）交给模型的目录、指引与上下文文字。
 */

export function tocBlock(lines: string[]): string {
  return lines.length > 0 ? `目录：\n${lines.join('\n')}` : '目录：未提供';
}

export function bootstrapGuidanceText(selectedIsIntro: boolean): string {
  const provided = selectedIsIntro ? 'Introduction（或前言/序言）正文' : '首个正文章节样本';
  return `已提供目录和${provided}。概述请聚焦核心问题、主要结构与核心框架；`
    + '材料足够时直接 submit_answer，只针对明确缺口继续检索，'
    + '不要默认补充作者履历或逐章、逐周细节。';
}

export const SKELETON_GUIDANCE = '已按目录顺序提供全书骨架：完整目录 + 每个正文章节的标题，不含正文内容。'
  + '作答请按书的大板块（part/section/阶段性主题）分组归纳，不要逐章各写一句；'
  + '每个板块写 2-4 句概括，合并引用该板块内代表性章节条目，一句可并列多个 [[cite:src_N]]；'
  + '引用哪章的条目就只支撑该章相关的陈述，勿张冠李戴；'
  + '骨架仅覆盖全书结构，不得仅凭章节标题作答——板块实质内容须先补充定向语义检索取得正文'
  + '证据，至多 1-2 轮并发检索（预算仅 4 次），然后必须 submit_answer，不得反复串行试探；'
  + '结尾允许少量综合句，但须明确标注为"综合概括"；'
  + '引用章节时使用章节标题原文中的编号/名称，不要自行为章节重新编号。';

export const DEGRADED_GUIDANCE_SUFFIX = '目录标题信息量低，已提供样本章；请以定向语义检索补齐主要板块后再作答。';

export function chapterHeaderLine(title: string): string {
  return `【章节：${title}】`;
}

export function sectionContextText(toc: string, memberLines: string): string {
  return `${toc}\n\n本部分包含以下章节：\n${memberLines}\n\n`
    + '注意：以上章节列表为目录解析得出的真实范围；若用户问题中提及的章节范围与此不符，'
    + '以此结构为准，并在回答中指出差异。';
}

export function exactChapterContextText(toc: string, targetRef: string): string {
  return `${toc}\n\n精确章节：${targetRef}`;
}
