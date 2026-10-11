/**
 * prompts/translation.ts — 选区翻译（translationService）的 prompt。
 * 短词/短语走「词性 + 释义」格式，长句只要译文。
 * 目标语言跟随界面：中文界面译成中文；英文界面译成英文，选中的本就是英文时给英文释义。
 */

export type TranslateTarget = 'zh' | 'en';

export const TRANSLATE_SYSTEM_PROMPT =
  'You are an English reading assistant. Respond ONLY with valid JSON, no markdown.';

const TRANSLATE_SYSTEM_PROMPT_EN =
  'You are a reading assistant. The target language is English. ' +
  'If the selected text is in another language, translate it into English. ' +
  'If it is already English, explain it in plain English instead: ' +
  'for a word or phrase give its part of speech and a concise definition; ' +
  'for a sentence give a short, clear English paraphrase. ' +
  'Write every JSON field value in English. Respond ONLY with valid JSON, no markdown.';

export function buildTranslateSystemPrompt(target: TranslateTarget = 'zh'): string {
  return target === 'en' ? TRANSLATE_SYSTEM_PROMPT_EN : TRANSLATE_SYSTEM_PROMPT;
}

export function buildTranslateUserPrompt(
  selectedText: string,
  contextSentence: string,
  target: TranslateTarget = 'zh',
): string {
  const isShort = selectedText.trim().split(/\s+/).length <= 4;
  if (target === 'en') {
    return isShort
      ? `Word/phrase: "${selectedText}"\nContext: "${contextSentence.slice(0, 200)}"\nTarget language: English\n` +
        `JSON format: {"translation":"English translation, or a short English gloss if already English","partOfSpeech":"noun/verb/adj/adv/phrase","explanation":"concise English definition"}`
      : `Sentence: "${selectedText}"\nTarget language: English\n` +
        `JSON format: {"translation":"English translation, or a plain English paraphrase if already English","partOfSpeech":"","explanation":""}`;
  }
  return isShort
    ? `Word/phrase: "${selectedText}"\nContext: "${contextSentence.slice(0, 200)}"\n` +
      `JSON format: {"translation":"中文","partOfSpeech":"noun/verb/adj/adv/phrase","explanation":"简短释义"}`
    : `Sentence: "${selectedText}"\n` +
      `JSON format: {"translation":"中文翻译","partOfSpeech":"","explanation":""}`;
}
