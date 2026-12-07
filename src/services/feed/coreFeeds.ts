/**
 * feed/coreFeeds.ts — 订阅的抓取与解析搬进了 core（架构 v2 任务 B2，知识库服务里定时拉取、关注都用它）。
 * 界面还要用其中几样（添加订阅面板的预览、平台链接识别），这里把界面这边的宿主配置配上：
 * 发请求走平台层 appFetch（Electron 里经主进程，绕开跨域、能设 UA），RSSHub 实例读本机偏好（见 ./rsshub），
 * 报错文案跟着界面语言。界面里的 feed 壳模块都先 import 这个文件。
 */
import { configureFeeds } from '@reading/core/feeds/config';
import { setUiLanguage } from '@reading/core/uiLang';
import i18n from '@/i18n';
import { appFetch } from '../httpClient';
import './rsshub';

// RSSHub 实例的配置在 ./rsshub（读本机偏好）
configureFeeds({ fetch: (input, init) => appFetch(input, init) });

const syncLanguage = () => setUiLanguage(i18n.language?.startsWith('en') ? 'en' : 'zh');
syncLanguage();
i18n.on?.('languageChanged', syncLanguage);
