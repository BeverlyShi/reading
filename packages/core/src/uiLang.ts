/**
 * uiLang.ts — 主进程侧的界面语言（原 src-tauri/src/ui_lang.rs）。
 *
 * 界面启动和每次切换语言后同步过来（set_ui_language）；返回给界面显示的报错用 tr() 按当前语言二选一。
 * 只翻界面：写进文件 / 数据库 / git 历史的字符串、给模型的内容都不走 tr()。
 */

let en = false;

/** "en" → 英文，其余一律中文 */
export function setUiLanguage(lang: string): void {
  en = lang === 'en';
}

export function isUiEn(): boolean {
  return en;
}

export function tr(zh: string, enText: string): string {
  return en ? enText : zh;
}
