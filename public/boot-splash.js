// 启动页（index.html 的 #boot-splash）文案跟界面语言走，判定口径同 src/i18n/index.ts 的 initialLanguage
// （这里拿不到 i18n，只能照抄）。单独成文件：打包后的 CSP 不允许内联脚本。
(function () {
  var lang = null;
  try {
    var cached = localStorage.getItem('ui_language');
    if (cached === 'zh' || cached === 'en') lang = cached;
    else if (localStorage.length > 0) lang = 'zh';
  } catch (e) { /* 读不到本机存储就按系统语言 */ }
  if (!lang) lang = (navigator.language || '').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
  if (lang !== 'en') return;
  var name = document.getElementById('boot-splash-name');
  var text = document.getElementById('boot-splash-text');
  if (name) name.textContent = 'ReadingWiki';
  if (text) text.textContent = 'Opening your library…';
})();
