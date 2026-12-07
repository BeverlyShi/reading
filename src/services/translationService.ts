import { isDesktop } from './env';
import i18n, { currentUiLanguage } from '@/i18n';
import { getApi } from './api';
import { chatComplete } from './llm/llmClient';
import { buildTranslateSystemPrompt, buildTranslateUserPrompt } from './prompts/translation';
import { getKeychainKey, saveKeychainKey } from './apiKeyStore';
import type { Translation, TranslationResult } from '@/types/translation';

// 译文 token 额度按所选文本长度动态计算：选得越长，给 AI 越大的回答空间，
// 避免长段译文被固定上限（曾写死为 200）截断成残缺 JSON 而解析报错。
const MAX_TOKENS_FLOOR = 256;    // 短词短句的下限，够装译文 + 词性 + 释义
const MAX_TOKENS_CEIL  = 4096;   // deepseek-v4-flash 安全上限，防止极端长选区请求过大
function calcMaxTokens(text: string): number {
  // 中文译文 token 数与原文长度大致成正比，乘以余量系数并预留 JSON 包裹开销
  const estimated = Math.ceil(text.length * 1.2) + 120;
  return Math.min(Math.max(estimated, MAX_TOKENS_FLOOR), MAX_TOKENS_CEIL);
}

// 兜底：当译文仍被截断、返回的是残缺 JSON 时，尽量从中抢救出已翻好的前半部分，
// 而不是直接抛错让用户看到一条冷冰冰的报错。
function salvagePartialTranslation(raw: string): TranslationResult | null {
  // 截断的内容通常形如 {"translation":"已翻译的部分……（缺失结尾引号与括号）
  const m = raw.match(/"translation"\s*:\s*"((?:[^"\\]|\\.)*)/);
  if (!m) return null;
  let text = m[1];
  // 尝试反转义抓到的片段；末尾若有残缺转义符则退回原始片段
  try { text = JSON.parse(`"${text}"`); } catch { /* keep raw fragment */ }
  if (!text.trim()) return null;
  return { translation: text, truncated: true };
}

/**
 * 选区翻译。经知识库服务里的模型网关，Key 不过界面：第三个参数是旧调用方（阅读页、转写页）传的 Key，已不用，
 * 留着只为签名兼容，等那几处改成只问「有没有 Key」后删掉。
 */
export async function translate(
  selectedText: string,
  contextSentence: string,
  _legacyApiKey?: string,
): Promise<TranslationResult> {
  const target = currentUiLanguage();
  const chatResult = await chatComplete('translate', [
    { role: 'system', content: buildTranslateSystemPrompt(target) },
    { role: 'user',   content: buildTranslateUserPrompt(selectedText, contextSentence, target) },
  ], { responseFormat: 'json', maxTokens: calcMaxTokens(selectedText), temperature: 0.3 });

  const content = chatResult.content;
  if (!content) throw new Error('Empty response');

  // finish_reason === 'length' 表示译文触达 token 上限被截断
  const truncated = chatResult.finishReason === 'length';

  let result: TranslationResult;
  try {
    result = JSON.parse(content) as TranslationResult;
  } catch {
    // 完整 JSON 解析失败 → 多半是被截断的残缺 JSON，尝试抢救前半部分
    const salvaged = salvagePartialTranslation(content);
    if (!salvaged) throw new Error(i18n.t('reader:translation.parseFailed'));
    return salvaged;
  }

  if (truncated) result.truncated = true;
  return result;
}

// ── API key helpers ────────────────────────────────────────────────────────
// BEV-298 P0：Key 只存 Keychain（apiKeyStore 统一存取 + 历史明文行懒迁移），禁止入库。
// 'deepseek_api_key' 是历史版本落库用的 settings 键，仅供迁移清理与 dev 兜底识别旧行。

const SETTINGS_KEY_DEEPSEEK = 'deepseek_api_key';

export async function getApiKey(): Promise<string> {
  return getKeychainKey('deepseek', SETTINGS_KEY_DEEPSEEK);
}

export async function saveApiKey(key: string): Promise<void> {
  await saveKeychainKey('deepseek', key, SETTINGS_KEY_DEEPSEEK);
}


// ── 存档（契约 translations.*） ──────────────────────────────────────────────

export async function saveTranslation(params: {
  bookId: string;
  sourceText: string;
  targetText: string;
  contextSentence?: string;
  cfiPosition?: string;
  highlightType: 'word' | 'sentence';
  isFlashcard: boolean;
}): Promise<Translation> {
  if (!isDesktop()) {
    return { id: crypto.randomUUID(), ...params, provider: 'deepseek', createdAt: Date.now() };
  }
  return getApi().call('translations.save', params);
}

export async function getBookTranslations(bookId: string): Promise<Translation[]> {
  if (!isDesktop()) return [];
  return getApi().call('translations.list', { bookId });
}

export async function deleteTranslation(id: string): Promise<void> {
  if (!isDesktop()) return;
  await getApi().call('translations.delete', { id });
}
