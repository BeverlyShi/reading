/**
 * editorDocParse — 正文 markdown → 编辑器初始文档（纯函数，界面线程与后台解析线程共用）。
 * 页面名在页头当大标题：开头那行 `# ` 与页面名同名就去掉，免得显示两遍；pageTitle 为 null 是正文片段，不处理。
 */
import type { JSONContent } from '@tiptap/react';
import { normalizeLeadingTitle } from '@reading/core/wikiMarkup';
import { markdownToDoc } from './markdownRoundtrip';

export function parseEditorDoc(body: string, pageTitle: string | null): JSONContent {
  return markdownToDoc(pageTitle === null ? body : normalizeLeadingTitle(body, pageTitle).body);
}
