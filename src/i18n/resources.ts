/**
 * i18n/resources.ts — 界面文案资源：每个语言一组 namespace，一个 namespace 对应 locales/<语言>/ 下一个 json。
 * 静态 import 打进包里，初始化同步完成（不走 http backend / 懒加载）。新增 namespace 在这里两种语言各登记一次。
 */
import zhCommon from './locales/zh/common.json';
import zhSidebar from './locales/zh/sidebar.json';
import zhSettings from './locales/zh/settings.json';
import zhTime from './locales/zh/time.json';
import enCommon from './locales/en/common.json';
import enSidebar from './locales/en/sidebar.json';
import enSettings from './locales/en/settings.json';
import enTime from './locales/en/time.json';

export const defaultNS = 'common';

export const resources = {
  zh: { common: zhCommon, sidebar: zhSidebar, settings: zhSettings, time: zhTime },
  en: { common: enCommon, sidebar: enSidebar, settings: enSettings, time: enTime },
} as const;
