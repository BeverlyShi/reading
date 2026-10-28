/**
 * i18n/resources.ts — 界面文案资源：每个语言一组 namespace，一个 namespace 对应 locales/<语言>/ 下一个 json。
 * 静态 import 打进包里，初始化同步完成（不走 http backend / 懒加载）。新增 namespace 在这里两种语言各登记一次。
 */
import zhCommon from './locales/zh/common.json';
import zhSidebar from './locales/zh/sidebar.json';
import zhSettings from './locales/zh/settings.json';
import zhTime from './locales/zh/time.json';
import zhEditor from './locales/zh/editor.json';
import zhTopics from './locales/zh/topics.json';
import zhMap from './locales/zh/map.json';
import zhWorkbench from './locales/zh/workbench.json';
import zhMaterials from './locales/zh/materials.json';
import zhPage from './locales/zh/page.json';
import zhFeeds from './locales/zh/feeds.json';
import zhDigest from './locales/zh/digest.json';
import zhReader from './locales/zh/reader.json';
import zhImport from './locales/zh/import.json';
import zhApp from './locales/zh/app.json';
import zhAgent from './locales/zh/agent.json';
import zhPhotos from './locales/zh/photos.json';
import enCommon from './locales/en/common.json';
import enSidebar from './locales/en/sidebar.json';
import enSettings from './locales/en/settings.json';
import enTime from './locales/en/time.json';
import enEditor from './locales/en/editor.json';
import enTopics from './locales/en/topics.json';
import enMap from './locales/en/map.json';
import enWorkbench from './locales/en/workbench.json';
import enMaterials from './locales/en/materials.json';
import enPage from './locales/en/page.json';
import enFeeds from './locales/en/feeds.json';
import enDigest from './locales/en/digest.json';
import enReader from './locales/en/reader.json';
import enImport from './locales/en/import.json';
import enApp from './locales/en/app.json';
import enAgent from './locales/en/agent.json';
import enPhotos from './locales/en/photos.json';

export const defaultNS = 'common';

export const resources = {
  zh: { common: zhCommon, sidebar: zhSidebar, settings: zhSettings, time: zhTime, editor: zhEditor, topics: zhTopics, map: zhMap, workbench: zhWorkbench, materials: zhMaterials, page: zhPage, feeds: zhFeeds, digest: zhDigest, reader: zhReader, import: zhImport, app: zhApp, agent: zhAgent, photos: zhPhotos },
  en: { common: enCommon, sidebar: enSidebar, settings: enSettings, time: enTime, editor: enEditor, topics: enTopics, map: enMap, workbench: enWorkbench, materials: enMaterials, page: enPage, feeds: enFeeds, digest: enDigest, reader: enReader, import: enImport, app: enApp, agent: enAgent, photos: enPhotos },
} as const;
