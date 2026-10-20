// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { buildTranslateSystemPrompt, buildTranslateUserPrompt, TRANSLATE_SYSTEM_PROMPT } from '../prompts/translation';
import { buildPrompt } from '../prompts/category';
import { buildCleanupPrompt } from '../prompts/transcript';

const chat = vi.hoisted(() => ({ chatComplete: vi.fn() }));
vi.mock('../llm/llmClient', () => ({ chatComplete: chat.chatComplete }));
vi.mock('../db', () => ({ getDb: vi.fn() }));
vi.mock('../apiKeyStore', () => ({ getKeychainKey: vi.fn(), saveKeychainKey: vi.fn() }));

const { translate } = await import('../translationService');

describe('划词翻译的目标语言', () => {
  it('中文目标：提示词与原来一致', () => {
    expect(buildTranslateSystemPrompt('zh')).toBe(TRANSLATE_SYSTEM_PROMPT);
    expect(buildTranslateUserPrompt('ephemeral', 'An ephemeral joy.')).toBe(
      'Word/phrase: "ephemeral"\nContext: "An ephemeral joy."\n'
      + 'JSON format: {"translation":"中文","partOfSpeech":"noun/verb/adj/adv/phrase","explanation":"简短释义"}',
    );
    expect(buildTranslateUserPrompt('This is a much longer sentence here.', '')).toContain('"translation":"中文翻译"');
  });

  it('英文目标：短词要英文释义，长句要英文译文 / 改写，示例里没有中文', () => {
    const system = buildTranslateSystemPrompt('en');
    expect(system).toContain('target language is English');
    expect(system).toContain('already English');
    const short = buildTranslateUserPrompt('ephemeral', 'An ephemeral joy.', 'en');
    expect(short).toContain('Target language: English');
    expect(short).toContain('"partOfSpeech"');
    expect(short).toContain('concise English definition');
    const long = buildTranslateUserPrompt('This is a much longer sentence here.', '', 'en');
    expect(long).toContain('Target language: English');
    expect(long).toContain('plain English paraphrase');
    expect(short + long + system).not.toMatch(/[一-鿿]/);
  });

  it('translate 按当前界面语言选目标', async () => {
    chat.chatComplete.mockResolvedValue({ content: '{"translation":"short-lived","partOfSpeech":"adj","explanation":"lasting a short time"}', finishReason: 'stop' });
    await translate('ephemeral', 'An ephemeral joy.', 'sk');
    expect(chat.chatComplete.mock.calls[0][1][1].content).toContain('"translation":"中文"');
    await i18n.changeLanguage('en');
    await translate('ephemeral', 'An ephemeral joy.', 'sk');
    const [system, user] = chat.chatComplete.mock.calls[1][1];
    expect(system.content).toContain('English');
    expect(user.content).toContain('Target language: English');
  });
});

describe('主题分类与转写清洗的输出语言', () => {
  it('分类：中文界面不变，英文界面要求新建主题名与摘要用英文、复用原名不翻译', () => {
    expect(buildPrompt([], 'seed').user).toBe(buildPrompt([], 'seed', 'zh').user);
    expect(buildPrompt([], 'seed').user).toContain('1-2句中文摘要');
    const en = buildPrompt(['认知科学'], 'seed', 'en').user;
    expect(en).toContain('Output language: English');
    expect(en).toContain('1-2 sentence English summary');
    expect(en).toContain('without translating');
  });

  it('转写清洗：保持原语言、不翻译', () => {
    expect(buildCleanupPrompt('0: hello')).toContain('保持原语言，不要翻译');
    expect(buildCleanupPrompt('0: hello')).toContain('do not translate');
  });
});
