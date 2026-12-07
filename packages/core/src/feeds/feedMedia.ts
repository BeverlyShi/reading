/**
 * feed/feedMedia.ts — 播客音频在条目正文里的写法（解析、阅读面板、收进主题三处共用）。
 *
 * 条目表不加列：音频地址以一个固定 class 的链接写进正文最前面（`<p><a class="feed-audio">`），
 * 能过现有消毒器、不用放开 audio 标签；阅读面板认到它就换成播放器，收进主题时据它改走播客导入。
 *
 * 这里不引消毒器（DOMPurify 拖着 DOM 环境）：收进主题那条链路只读不写，保持轻。
 */

/** 正文里标记音频地址的那个链接的 class */
export const FEED_AUDIO_CLASS = 'feed-audio';

/** 只认 http(s) 地址，别的（javascript: 之类）一律 null */
export function httpUrl(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 纯文本简介 → 段落 HTML（按换行分段，网址变成链接）；YouTube 简介、小宇宙的纯文本简介都走这里 */
export function plainTextToParagraphs(text: string): string {
  return text.split(/\n+/).map(line => line.trim()).filter(Boolean)
    .map(line => `<p>${escapeHtml(line).replace(/https?:\/\/[^\s<>"']+/g, url => `<a href="${url}">${url}</a>`)}</p>`)
    .join('');
}

/** 音频链接那一段：插在正文最前面 */
export function feedAudioParagraph(audioUrl: string): string {
  return `<p><a class="${FEED_AUDIO_CLASS}" href="${escapeHtml(audioUrl)}">收听</a></p>`; // i18n-exception: 写进数据库的正文，阅读面板会换成播放器
}

/** 从条目正文里取音频地址（没有就 null）；有 DOM 用 DOM，没有退回正则 */
export function feedAudioUrl(contentHtml: string | null | undefined): string | null {
  if (!contentHtml || !contentHtml.includes(FEED_AUDIO_CLASS)) return null;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(contentHtml, 'text/html');
    return httpUrl(doc.querySelector(`a.${FEED_AUDIO_CLASS}`)?.getAttribute('href'));
  }
  const m = contentHtml.match(/<a[^>]*class="feed-audio"[^>]*href="([^"]+)"/) ?? contentHtml.match(/<a[^>]*href="([^"]+)"[^>]*class="feed-audio"/);
  return m ? httpUrl(m[1].replace(/&amp;/g, '&')) : null;
}

/** 去掉正文里的音频链接段（阅读面板另放播放器，不再显示那个「收听」链接） */
export function stripFeedAudio(contentHtml: string): string {
  return contentHtml.replace(/<p>\s*<a[^>]*class="feed-audio"[^>]*>[\s\S]*?<\/a>\s*<\/p>/, '');
}
