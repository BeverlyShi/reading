// 深读官网共用脚本：导航描边、进场淡入、按系统调换下载按钮顺序、指南目录高亮。
// 不加载任何第三方库；脚本失败时页面照常可读（.reveal 只在 html.js 下才隐藏）。

(function () {
  var root = document.documentElement;
  root.classList.add('js');

  // 导航：滚离顶部后出一条细描边
  var nav = document.querySelector('.site-nav');
  if (nav) {
    var onScroll = function () { nav.classList.toggle('scrolled', window.scrollY > 8); };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  // Windows 访客：把 Windows 下载按钮换到前面并改成主按钮
  if (/Windows/i.test(navigator.userAgent)) {
    document.querySelectorAll('.download-row').forEach(function (row) {
      var mac = row.querySelector('[data-os="mac"]');
      var win = row.querySelector('[data-os="windows"]');
      if (!mac || !win) return;
      row.insertBefore(win, mac);
      mac.classList.replace('btn-primary', 'btn-secondary');
      win.classList.replace('btn-secondary', 'btn-primary');
    });
  }

  // 进场：元素进入视口时淡入一次
  var items = document.querySelectorAll('.reveal');
  if (!('IntersectionObserver' in window)) {
    items.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        io.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px' });
    items.forEach(function (el) { io.observe(el); });
  }

  // 首屏宣传片：系统开了「减少动态效果」就不自动播，停在封面等人点
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    document.querySelectorAll('.hero-video video[autoplay]').forEach(function (v) {
      v.removeAttribute('autoplay');
      v.pause();
    });
  }

  // 语言切换：点了就记住选择，之后不再按浏览器语言自动分流
  document.querySelectorAll('[data-lang]').forEach(function (a) {
    a.addEventListener('click', function () {
      try { localStorage.setItem('rw.lang', a.getAttribute('data-lang')); } catch (e) {}
    });
  });

  // 滚动联动目录（指南页 .toc、首页功能区 .feature-nav）：读到哪一节就高亮哪一项
  function scrollspy(selector) {
    var links = document.querySelectorAll(selector);
    if (!links.length || !('IntersectionObserver' in window)) return;
    var byId = {};
    links.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a; });
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        links.forEach(function (a) { a.classList.remove('active'); });
        var link = byId[entry.target.id];
        if (link) link.classList.add('active');
      });
    }, { rootMargin: '-35% 0px -60% 0px' });
    Object.keys(byId).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) spy.observe(el);
    });
  }
  scrollspy('.toc a');
  scrollspy('.feature-nav a');
})();
