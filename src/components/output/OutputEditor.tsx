/**
 * OutputEditor — 输出文档的块编辑器（输出 tab · 批 1）
 *
 * BlockNote 的默认块集（段落/标题/列表/引用/代码/表格/图片…），不加自定义块。
 * markdown 是唯一持久化格式：挂载时把磁盘那份 parse 成块，之后每次改动序列化回 markdown
 * 交给外层落盘（往返是 lossy 的，BlockNote 表达不了的语法会被抹平——这是选块编辑器的代价）。
 *
 * 编辑器只在挂载时吃一次内容，换文档靠外层换 key 重建（与 WikiEditor 同一套做法）。
 * 首次 parse 也会触发 onChange，用 ready 挡住：不挡的话一打开就会把归一化后的
 * markdown 写回磁盘，白留一个 git 提交。
 */

import { useEffect, useRef, useState } from 'react';
import { zh } from '@blocknote/core/locales';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/shadcn';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/shadcn/style.css';

export function OutputEditor({ markdown, onChange, onError }: {
  /** 挂载时的初始正文（markdown）；之后的变化由外层换 key 重建来接 */
  markdown: string;
  /** 每次改动后的整份 markdown */
  onChange: (markdown: string) => void;
  /** 解析失败：外层出提示，别让用户对着白屏 */
  onError: (message: string) => void;
}) {
  const editor = useCreateBlockNote({ dictionary: zh });
  const [ready, setReady] = useState(false);
  const readyRef = useRef(false);

  useEffect(() => {
    try {
      const blocks = editor.tryParseMarkdownToBlocks(markdown);
      // 空文档 parse 出空数组，replaceBlocks 会把文档清空到非法状态——留着默认那个空段落
      if (blocks.length > 0) editor.replaceBlocks(editor.document, blocks);
      readyRef.current = true;
      setReady(true);
    } catch (e) {
      onError(e instanceof Error ? e.message : '这篇文档解析失败');
    }
    // 初始内容只吃一次：markdown 变了要换 key 重建，不在这里回灌（会打断光标）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  return (
    <BlockNoteView
      editor={editor}
      theme="light"
      editable={ready}
      onChange={() => {
        // parse 阶段的那次 onChange 不算用户改动
        if (!readyRef.current) return;
        onChange(editor.blocksToMarkdownLossy(editor.document));
      }}
    />
  );
}
