/**
 * content.js — 页面侧正文抽取（插件导入批次 2）
 *
 * 由 background.js 在点击工具栏按钮时注入，紧跟在 vendor/Readability.js 之后执行，
 * 因此这里直接用同一隔离世界里的全局 Readability。
 *
 * 只负责「抽取 + 组装 payload」，不发网络请求——发送、端口探测、token 都在 background。
 * 返回值会作为 executeScript 的结果回到 background，故末尾必须是一个 IIFE 表达式。
 *
 * payload 字段口径与 Rust 侧 ImportPayload / 前端 ExtensionPayload 严格一致：
 * capturedAt 是毫秒时间戳（数字），不是 ISO 字符串——两侧都按数字解析。
 */

(() => {
  try {
    // YouTube watch/shorts/short-link pages often have no Readability article at all.
    // Keep the import useful with the title and description when available, and allow
    // an empty description so a video is still saved for playback.
    const videoId = getYouTubeVideoId(location.href);
    if (videoId) {
      const meta = (name) => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content?.trim() || '';
      const title = (meta('og:title') || document.querySelector('h1')?.textContent || document.title || '').replace(/\s+-\s+YouTube\s*$/i, '').trim();
      const description = meta('og:description') || meta('description') || document.querySelector('#description')?.textContent?.trim() || '';
      const html = description ? `<p>${escapeHtml(description)}</p>` : '';
      return {
        ok: true,
        payload: {
          url: location.href,
          title,
          html,
          siteName: 'YouTube',
          capturedAt: Date.now(),
        },
      };
    }

    // 传副本给 Readability：它会就地改 DOM，直接喂 document 会把用户当前页面拆了
    const article = new Readability(document.cloneNode(true)).parse();
    if (!article || !article.content || !article.content.trim()) {
      return { ok: false, code: 'EXTRACT_FAILED' };
    }
    return {
      ok: true,
      payload: {
        url: location.href,
        title: (article.title || document.title || '').trim(),
        html: article.content,
        siteName: article.siteName || undefined,
        capturedAt: Date.now(),
      },
    };
  } catch (err) {
    return { ok: false, code: 'EXTRACT_FAILED', message: String(err) };
  }

  function getYouTubeVideoId(value) {
    let url;
    try { url = new URL(value); } catch { return null; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    let id = '';
    if (host === 'youtu.be') id = url.pathname.split('/').filter(Boolean)[0] || '';
    else if (host === 'youtube.com' && url.pathname === '/watch') id = url.searchParams.get('v') || '';
    else if (host === 'youtube.com' && url.pathname.startsWith('/shorts/')) id = url.pathname.split('/')[2] || '';
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  }

  function escapeHtml(value) {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
})();
