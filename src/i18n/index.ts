/**
 * i18n/index.ts — 界面语言（i18next + react-i18next）。规范见 docs/architecture/design-spec.md §8「界面语言（i18n）」。
 *
 * - 启动语言同步决定，免得先闪一下中文再变英文：本机缓存（localStorage `ui_language`）→ 系统语言。
 *   之后 App 读一次 settings 表里的显式选择（syncUiLanguageFromDb），与当前不同再切。
 * - settings 表只存用户手动切过的选择；没切过就每次跟随系统。
 * - Rust 侧的用户可见文案跟随界面语言：每次 languageChanged 都 invoke `set_ui_language` 同步过去。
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

/**
 * 把界面语言同步给 Rust（命令报错等用户可见文案按它出中 / 英文）。挂在 languageChanged 上：启动定下语言、
 * 手动切换、读 settings 表后切换都会走到。非 Tauri 环境跳过；同步失败只警告，不影响界面切换。
 * 不 import services/env：免得各测试对它的 mock 牵连到 i18n 本身。
 */
function syncRustLang(lng: string) {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  void import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('set_ui_language', { lang: lng === 'en' ? 'en' : 'zh' }))
    .catch(e => console.warn('[i18n] failed to sync ui_language to Rust:', e));
}

i18n.on('languageChanged', syncDocumentLang);
i18n.on('languageChanged', syncRustLang);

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
