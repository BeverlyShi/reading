/**
 * zhihu.ts — 知乎回答导入（原 src-tauri/src/lib.rs 的 zhihu_fetch_run / zhihu_fetch_close）。
 *
 * 知乎对没有 Cookie 的纯 HTTP 请求一律回 403 + zse-ck 风控挑战页，必须在真实浏览器环境里跑通它自己
 * 的验证脚本才放行正文。这里开一个隐藏窗口加载回答页，页内脚本从 js-initialData（首选）/ DOM（兜底）
 * 抽正文放进队列，主进程每 500ms 取一次，转成 zhihu-fetch-progress 事件发给界面。最长约 100 秒自动关窗。
 */

import { BrowserWindow } from 'electron';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { emit } from './ipc';

// i18n-exception: 在知乎页面里跑的抽取脚本（含匹配中文风控文案的正则）
const ZHIHU_FETCH_SCRIPT = "\n(function () {\n  if (window.top !== window) return; // 只在顶层页面运行\n  if (window.__ZHFETCH_STARTED) return;\n  window.__ZHFETCH_STARTED = true;\n  function emit(entry) {\n    // 主进程每 500ms 来取一次队列（Electron 版没有页内事件通道）\n    try {\n      (window.__ZHFETCH_QUEUE = window.__ZHFETCH_QUEUE || []).push(encodeURIComponent(JSON.stringify(entry)));\n    } catch (e) {}\n  }\n  function report(stage, data) {\n    var entry = { stage: stage, t: Date.now() };\n    if (data) for (var k in data) entry[k] = data[k];\n    emit(entry);\n  }\n  report('init', { hostname: location.hostname });\n\n  function answerId() {\n    var m = location.pathname.match(/answer\\/(\\d+)/);\n    return m ? m[1] : null;\n  }\n\n  // 正文里的图片归一化：知乎懒加载把真实地址放在 data-actualsrc/data-original，\n  // 真实 src 可能是占位图。提升真实地址到 src，并删掉重复的 <noscript> 镜像图。\n  function normalizeImages(html) {\n    var d = document.createElement('div');\n    d.innerHTML = html;\n    var imgs = d.querySelectorAll('img');\n    for (var i = 0; i < imgs.length; i++) {\n      var img = imgs[i];\n      var real = img.getAttribute('data-actualsrc') || img.getAttribute('data-original') || img.getAttribute('data-src');\n      var cur = img.getAttribute('src') || '';\n      if (real && (!cur || cur.indexOf('data:') === 0)) img.setAttribute('src', real);\n      img.removeAttribute('data-actualsrc');\n      img.removeAttribute('data-original');\n      img.removeAttribute('data-src');\n    }\n    var ns = d.querySelectorAll('noscript');\n    for (var j = 0; j < ns.length; j++) ns[j].parentNode.removeChild(ns[j]);\n    return d.innerHTML;\n  }\n\n  // 首选：服务端直出的 js-initialData JSON（最干净，含正文 HTML + 作者 + 问题标题）\n  function tryInitialData() {\n    var el = document.getElementById('js-initialData');\n    if (!el) return null;\n    try {\n      var j = JSON.parse(el.textContent);\n      var ent = j && j.initialState && j.initialState.entities;\n      var answers = ent && ent.answers;\n      if (!answers) return null;\n      var aid = answerId();\n      var ans = (aid && answers[aid]) || answers[Object.keys(answers)[0]];\n      if (!ans || !ans.content) return null;\n      return {\n        source: 'initialData',\n        title: (ans.question && ans.question.title) || '',\n        author: (ans.author && ans.author.name) || '',\n        voteup: ans.voteupCount,\n        contentHtml: ans.content,\n      };\n    } catch (e) { return null; }\n  }\n\n  // 兜底：从渲染后的 DOM 抓正文容器\n  function tryDom() {\n    var inner = document.querySelector('.AnswerCard .RichContent-inner, .QuestionAnswer-content .RichContent-inner, .RichContent-inner');\n    if (!inner || !inner.innerHTML.trim()) return null;\n    var titleEl = document.querySelector('.QuestionHeader-title');\n    var ogTitle = document.querySelector('meta[property=\"og:title\"]');\n    var authorEl = document.querySelector('.AnswerCard .AuthorInfo-name, .AuthorInfo-name');\n    return {\n      source: 'dom',\n      title: (titleEl && titleEl.innerText) || (ogTitle && ogTitle.getAttribute('content')) || '',\n      author: (authorEl && authorEl.innerText) || '',\n      contentHtml: inner.innerHTML,\n    };\n  }\n\n  function plain(html) {\n    var d = document.createElement('div');\n    d.innerHTML = html;\n    return (d.innerText || d.textContent || '').trim();\n  }\n\n  // 风控/登录墙提示，便于上层给出针对性文案\n  function wallHint() {\n    if (document.getElementById('zh-zse-ck') || document.querySelector('meta#zh-zse-ck')) return 'zse-ck-challenge';\n    var bt = document.body ? document.body.innerText.slice(0, 200) : '';\n    if (/系统监测|安全验证|unhuman|异常流量/.test(bt)) return 'risk-wall'; // i18n-exception: 匹配知乎页面上的中文风控文案\n    if (document.querySelector('.signFlowModal, .Login-content')) return 'login-wall';\n    return null;\n  }\n\n  var tries = 0;\n  var timer = setInterval(function () {\n    tries++;\n    var data = tryInitialData() || tryDom();\n    if (data && data.contentHtml) {\n      clearInterval(timer);\n      var html = normalizeImages(data.contentHtml);\n      report('content', {\n        source: data.source,\n        title: (data.title || '').slice(0, 200),\n        author: data.author || '',\n        voteup: data.voteup,\n        charCount: plain(html).length,\n        contentHtml: html,\n      });\n      return;\n    }\n    if (tries % 6 === 0) {\n      report('waiting', { try: tries, wall: wallHint() });\n    }\n    if (tries > 60) { // ~30s\n      clearInterval(timer);\n      report('timeout', { wall: wallHint(), title: String(document.title).slice(0, 80) });\n    }\n  }, 500);\n})();\n";

const SAFARI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';

let current: { win: BrowserWindow; timer: NodeJS.Timeout } | null = null;

function closeCurrent(): void {
  if (!current) return;
  clearInterval(current.timer);
  if (!current.win.isDestroyed()) current.win.destroy();
  current = null;
}

registerCommand('zhihu_fetch_run', a => {
  closeCurrent();
  let url: URL;
  try {
    url = new URL(String(a.answerUrl));
  } catch (e) {
    throw new Error(tr(`URL 无效: ${(e as Error).message}`, `Invalid URL: ${(e as Error).message}`));
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(tr('URL 无效', 'Invalid URL'));
  const win = new BrowserWindow({
    width: 1100,
    height: 800,
    show: !!a.visible,
    title: 'zhihu-fetch',
    webPreferences: { partition: 'persist:zhihu', contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setUserAgent(SAFARI_UA);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('dom-ready', () => {
    win.webContents.executeJavaScript(ZHIHU_FETCH_SCRIPT).catch(() => {});
  });
  void win.loadURL(url.toString());

  let ticks = 0;
  const timer = setInterval(async () => {
    ticks++;
    if (win.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (ticks > 200) {
      closeCurrent();
      return;
    }
    try {
      const items = (await win.webContents.executeJavaScript(
        '(function(){var q=window.__ZHFETCH_QUEUE||[];window.__ZHFETCH_QUEUE=[];return q;})()',
      )) as string[];
      for (const payload of items) emit('zhihu-fetch-progress', payload);
    } catch {
      // 页面正在跳转，下一轮再取
    }
  }, 500);
  current = { win, timer };
});

registerCommand('zhihu_fetch_close', () => closeCurrent());
