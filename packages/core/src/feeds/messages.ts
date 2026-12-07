/**
 * feeds/messages.ts — 订阅抓取报给用户看的原因（认出平台但取不到、没有公开订阅源……）。
 *
 * 这些错误在知识库服务里产生（关注、定时拉取记进 last_error），服务没有界面的 i18n 资源，所以按 core 的 tr() 二选一；
 * 界面语言由宿主同步（服务读设置 ui_language，界面随 i18n 切换调 setUiLanguage）。原文案沿用 feeds.json 的 errors.*。
 */
import { tr } from '../uiLang.js';

export const feedMessages = {
  youtubeChannelFailed: (reason: string) => tr(`YouTube 频道页打不开：${reason}`, `Couldn't open the YouTube channel page: ${reason}`),
  youtubeChannelNotFound: () =>
    tr('在这个 YouTube 页面里没找到频道，换成频道主页（youtube.com/@名字）再试', "No channel found on this YouTube page. Try the channel's home page (youtube.com/@name)"),
  appleLookupFailed: (reason: string) => tr(`苹果播客查询失败：${reason}`, `Apple Podcasts lookup failed: ${reason}`),
  appleNoFeed: () => tr('这档节目没有公开 RSS（可能是苹果独家），订阅不了', 'This show has no public RSS feed (it may be an Apple exclusive)'),
  xiaoyuzhouParseFailed: () =>
    tr('没能从小宇宙节目页读出单集，可能是小宇宙改版了', "Couldn't read episodes from the Xiaoyuzhou show page. The site may have changed"),
  xiaoyuzhouFetchFailed: (reason: string) => tr(`小宇宙节目页打不开：${reason}`, `Couldn't open the Xiaoyuzhou show page: ${reason}`),
  xAccountNotFound: (handle: string) => tr(`找不到这个 X 账号：@${handle}`, `Couldn't find this X account: @${handle}`),
  xAccountFailed: (reason: string) => tr(`X 账号信息取不到：${reason}`, `Couldn't load the X account: ${reason}`),
  noPublicFeed: () =>
    tr(
      '这个网站没有公开订阅源（RSS/Atom）。可以直接粘贴 feed 地址、rsshub:// 路由或第三方镜像地址',
      'This site has no public feed (RSS/Atom). Paste a feed URL, an rsshub:// route, or a mirror URL instead.',
    ),
  xAlreadySubscribed: (handle: string, title: string) =>
    tr(`已经订阅过 @${handle}（「${title}」），没有重复添加`, `You already follow @${handle} ("${title}"), so it wasn't added again`),
  rssHubFailed: (reason: string) => tr(`这个 RSSHub 路由拉不动：${reason}`, `Couldn't fetch this RSSHub route: ${reason}`),
};

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
