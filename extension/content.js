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
})();
