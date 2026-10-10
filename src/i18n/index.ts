/**
 * i18n/index.ts — 界面语言（i18next + react-i18next）。规范见 docs/architecture/design-spec.md §8「界面语言（i18n）」。
 *
 * - 启动语言同步决定，免得先闪一下中文再变英文：本机缓存（localStorage `ui_language`）→ 系统语言。
 *   之后 App 读一次 settings 表里的显式选择（syncUiLanguageFromDb），与当前不同再切。
 * - settings 表只存用户手动切过的选择；没切过就每次跟随系统。
 * - 发布开关：I18N_RELEASED 为 false 时只有开发版能切，发布版固定中文、不读系统语言、侧栏不出切换按钮。
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { defaultNS, resources } from './resources';

export type UiLanguage = 'zh' | 'en';

/** 批 3 全部翻完后改成 true */
export const I18N_RELEASED = false;
export const i18nAvailable = I18N_RELEASED || import.meta.env.DEV;

const CACHE_KEY = 'ui_language';

/** 系统语言是中文 → 中文，其余一律英文 */
export function detectSystemLanguage(): UiLanguage {
  const lang = typeof navigator === 'undefined' ? '' : navigator.language ?? '';
  return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function isUiLanguage(value: unknown): value is UiLanguage {
  return value === 'zh' || value === 'en';
}

function readCache(): UiLanguage | null {
  try {
    const value = localStorage.getItem(CACHE_KEY);
    return isUiLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

function writeCache(lang: UiLanguage) {
  try {
    localStorage.setItem(CACHE_KEY, lang);
  } catch {
    // 写不进去（隐私模式、配额满）：下次启动等 DB 那一份再切过来
  }
}

function initialLanguage(): UiLanguage {
  if (!i18nAvailable) return 'zh';
  return readCache() ?? detectSystemLanguage();
}

function syncDocumentLang(lng: string) {
  if (typeof document !== 'undefined') document.documentElement.lang = lng === 'en' ? 'en' : 'zh-CN';
}

i18n.on('languageChanged', syncDocumentLang);

void i18n.use(initReactI18next).init({
  resources,
  defaultNS,
  ns: Object.keys(resources.zh),
  lng: initialLanguage(),
  fallbackLng: 'zh',
  supportedLngs: ['zh', 'en'],
  interpolation: { escapeValue: false },
  initAsync: false,
});
syncDocumentLang(i18n.language);

/** 当前界面语言（不在两种之内的一律按中文算） */
export function currentUiLanguage(): UiLanguage {
  return i18n.language === 'en' ? 'en' : 'zh';
}

/** 用户手动切换：立即换语言（App 按语言 key 整棵重挂），并记进本机缓存与 settings 表 */
export async function setUiLanguage(lang: UiLanguage): Promise<void> {
  await i18n.changeLanguage(lang);
  writeCache(lang);
  try {
    const { saveUiLanguage } = await import('@/services/bookService');
    await saveUiLanguage(lang);
  } catch (e) {
    console.error('[i18n] failed to persist ui_language:', e);
  }
}

/** 启动时读一次 settings 表里的显式选择；和当前不同就切过去并回写缓存 */
export async function syncUiLanguageFromDb(): Promise<void> {
  if (!i18nAvailable) return;
  try {
    const { getUiLanguage } = await import('@/services/bookService');
    const saved = await getUiLanguage();
    if (!saved) return;
    writeCache(saved);
    if (saved !== currentUiLanguage()) await i18n.changeLanguage(saved);
  } catch (e) {
    console.error('[i18n] failed to load ui_language:', e);
  }
}

export default i18n;
