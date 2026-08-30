/**
 * WikiEditor — wiki 正文的所见即所得编辑（wiki 编辑器 · 批 1）
 *
 * 编辑的是剥掉页头的正文，进出都走 markdownRoundtrip 那一个出入口：磁盘 markdown 仍是唯一
 * 事实源，编辑器只是它的一个视图。版面照阅读态（WikiMarkdown）的 prose 抄一份，两态长得基本一样。
 * 批 1 不做斜杠菜单、`[[` 补全，也不给容器块/公式做富渲染——它们以源码块的样子待着，
 * 能改、能删、存回去一个字节不差（见 wikiMarkdownRoundtrip 测试）。
 */

import { useEffect, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Placeholder } from '@tiptap/extensions';
import { docToMarkdown, markdownToDoc, wikiMarkdownExtensions } from '@/services/wiki/markdownRoundtrip';

export function WikiEditor({ body, onChange }: {
  /** 初始正文（已剥掉 frontmatter）。换页面/换编辑模式时由 key 强制重建，不做受控同步 */
  body: string;
  /** 每次改动回调一次最新正文 markdown，外壳拿它判断脏与保存 */
  onChange: (markdown: string) => void;
}) {
  // 初始文档只在挂载时转一次：body 会随着编辑回流（外壳拿它当草稿），不冻住就是每次按键白转一遍
  const [initialDoc] = useState(() => markdownToDoc(body));

  const editor = useEditor({
    extensions: [
      ...wikiMarkdownExtensions,
      Placeholder.configure({ placeholder: '写点什么…' }),
    ],
    content: initialDoc,
    editorProps: {
      attributes: {
        // 版面与 WikiMarkdown 同源；outline-none 去掉 contenteditable 的聚焦框
        class: 'prose prose-sm prose-neutral max-w-none outline-none [&>ul]:pl-4 [&>ol]:pl-4',
      },
    },
    onUpdate: ({ editor: instance }) => onChange(docToMarkdown(instance.getJSON())),
  });

  // 进编辑态就把光标放进去，省一次点击
  useEffect(() => {
    editor?.commands.focus('start');
  }, [editor]);

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
