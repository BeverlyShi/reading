/**
 * OutputEditor — 输出文档的编辑器（输出 tab · 批 1，编辑器换 Tiptap 批 2）
 *
 * 与 wiki 正文共用同一套编辑器（WikiEditor）和同一条 markdown 往返（markdownRoundtrip）：
 * 磁盘上仍是一份 markdown，认不出的语法原样待着，存回去一个字节不差。
 * `[[链接]]` 的补全与点击跳转都与 wiki 页一致（候选来自 wiki 索引）：输出文档本身也是索引里的
 * 一页（type 为 output），链得出去也被链回来。
 * `/` 块菜单也是共用的（见 slashMenu），只有「标题 1」是输出文档独有的一项——wiki 页面的
 * 一级标题由页头的页面名承担。
 *
 * 编辑器只在挂载时吃一次内容，换文档靠外层换 key 重建（与 WikiEditor 同一套做法）。
 */

import { useMemo, type Ref } from 'react';
import { buildNameIndex } from '@/services/wiki/pageView';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { WikiEditor, type WikiEditorHandle } from '@/components/wiki/WikiEditor';
import type { OpenPeek } from '@/components/wiki/peekContext';

export function OutputEditor({ markdown, onChange, rel, onOpenPage, onSuggestingChange, editorRef, onCursorLinks }: {
  /** 挂载时的初始正文（markdown）；之后的变化由外层换 key 重建来接 */
  markdown: string;
  /** 每次改动后的整份 markdown */
  onChange: (markdown: string) => void;
  /** 当前文档路径：喂给 NodeView 按文档目录解析图片的相对路径 */
  rel: string;
  /** 点正文里的 `[[链接]]`：宽屏开预览栏，窄屏整页跳转（由外壳决定给哪个） */
  onOpenPage: OpenPeek;
  /** `[[` 补全菜单开/关：外层据此暂缓自动保存 */
  onSuggestingChange?: (active: boolean) => void;
  /** 线索面板的「引用」按钮要往光标处插 `[[页面]]`，句柄从这儿透出去 */
  editorRef?: Ref<WikiEditorHandle>;
  /** 光标所在段落引用到了哪几页：线索面板据此跟着光标换焦点 */
  onCursorLinks?: (rels: string[]) => void;
}) {
  // 与 wiki 同一份索引：`[[链接]]` 判存在、补全候选都按全库口径来
  const { index } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);

  return (
    <WikiEditor
      body={markdown}
      onChange={onChange}
      names={names}
      rel={rel}
      fromType="output"
      onOpenPage={onOpenPage}
      onSuggestingChange={onSuggestingChange}
      kind="output"
      editorRef={editorRef}
      onCursorLinks={onCursorLinks}
    />
  );
}
