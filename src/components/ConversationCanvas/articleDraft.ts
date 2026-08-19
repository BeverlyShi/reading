/**
 * articleDraft.ts — 「生成文章」入口与产出物阅读面板的纯逻辑
 *
 * 入口在 ArticleDraftEntry.tsx、阅读面板在 ArticleViewPanel.tsx；这里只放能脱开 React 单测的三件事：
 * 入口可用性（空章 / 空大纲不发起调用）、导出文件名、复制与下载 Markdown。
 * 复制的 clipboard 兜底口径同 ChatPanel 的复制回答，下载口径同 AgentLab 的导出 trace。
 */

import type { SidebarOutline, SidebarOutlineChapter } from './canvasOutline';

/** 整纲能不能生成：任何一章有观点就行（待整理区不算——它不进文章）。 */
export function canDraftOutline(outline: SidebarOutline): boolean {
  return outline.chapters.some(ch => ch.nodes.length > 0);
}

/** 单章能不能生成。 */
export function canDraftChapter(chapter: SidebarOutlineChapter): boolean {
  return chapter.nodes.length > 0;
}

/** 入口置灰时的提示（点不动也要说清为什么）。 */
export const EMPTY_DRAFT_HINT = '大纲里还没有观点，先提炼一些内容再生成文章';

/** 文件名里不能出现的字符（跨平台取交集，一律换成下划线）。 */
const UNSAFE_FILENAME = /[\\/:*?"<>|\n\r\t]/g;

/** 导出文件名：`<范围标题>-草稿.md`，标题为空或全是非法字符时退回「文章草稿」。 */
export function draftFileName(title: string): string {
  const safe = title.replace(UNSAFE_FILENAME, '_').trim().slice(0, 60);
  return `${safe || '文章草稿'}-草稿.md`;
}

/** 复制到剪贴板（Tauri WKWebView 支持 navigator.clipboard；兜底走临时 textarea）。 */
export async function copyDraft(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/** 导出 .md：Blob + 一次性 <a download>（同 AgentLabPage 导出 trace 的做法）。 */
export function downloadDraft(text: string, fileName: string): void {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
