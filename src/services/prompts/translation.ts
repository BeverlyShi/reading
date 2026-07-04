/**
 * prompts/translation.ts — 选区翻译（translationService）的 prompt。
 * 短词/短语走「词性 + 释义」格式，长句只要译文。
 */

export const TRANSLATE_SYSTEM_PROMPT =
  'You are an English reading assistant. Respond ONLY with valid JSON, no markdown.';

export function buildTranslateUserPrompt(selectedText: string, contextSentence: string): string {
  const isShort = selectedText.trim().split(/\s+/).length <= 4;
  return isShort
    ? `Word/phrase: "${selectedText}"\nContext: "${contextSentence.slice(0, 200)}"\n` +
      `JSON format: {"translation":"中文","partOfSpeech":"noun/verb/adj/adv/phrase","explanation":"简短释义"}`
    : `Sentence: "${selectedText}"\n` +
      `JSON format: {"translation":"中文翻译","partOfSpeech":"","explanation":""}`;
}
