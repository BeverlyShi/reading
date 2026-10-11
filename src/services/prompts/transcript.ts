/**
 * prompts/transcript.ts — 转写清洗（transcriptionService）的 prompt：补标点 + 分自然段。
 * 红线①（序号与句子一一对应不可变）在服务侧逐批校验。
 */

/** numbered：每行「序号: 文本」的逐句转写结果 */
export function buildCleanupPrompt(numbered: string): string {
  return (
    '下面是语音转写的逐句结果，每行格式为「序号: 文本」。\n' +
    '只做两件事：①为每句补全标点；②把连续的句子归拢成自然段。\n' +
    '严禁合并、拆分、增删或改写句子，序号与句子必须一一对应保持不变。\n' +
    '保持原语言，不要翻译：原文是什么语言就用什么语言输出（Keep the original language; do not translate）。\n' +
    '返回 JSON：{"sentences":[{"idx":0,"text":"补标点后的文本"}...],"paragraphs":[[0,1],[2,3,4]]}' +
    '（paragraphs 为每段包含的句子序号，序号沿用上面给出的原序号）。\n\n' +
    numbered
  );
}
