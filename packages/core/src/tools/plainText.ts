/**
 * tools/plainText.ts — HTML 正文剥成纯文本（读工具共用）。
 *
 * 库里存的正文多半是 HTML（资料的 content_raw、订阅条目的 content_html），直接透出去等于
 * 拿标签填满模型的字符预算。这里是 node 与浏览器都跑得到的正则版——DOMParser 只有 app 侧有，
 * 而同一句话在两个宿主里必须剥成同样的结果。
 */

export function toPlainText(raw: string): string {
  if (!raw.trimStart().startsWith('<')) return raw.trim();
  return raw
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
