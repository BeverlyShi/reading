/**
 * WikiEditor — wiki 正文的所见即所得编辑（wiki 编辑器 · 批 1，富渲染批 2a）
 *
 * 编辑的是剥掉页头的正文，进出都走 markdownRoundtrip 那一个出入口：磁盘 markdown 仍是唯一
 * 事实源，编辑器只是它的一个视图。版面照阅读态（WikiMarkdown）的 prose 抄一份，两态长得基本一样。
 * 批 2a 起公式、容器块、`[[链接]]`、图片都按阅读态同款样式渲染（见 wikiEditorExtensions）；
 * 认不出的语法仍以源码块的样子待着，能改、能删、存回去一个字节不差（见往返测试）。
 * 批 2b 起输入 `[[` 弹页面补全（见 wikiLinkSuggestion），行首输入 `/` 弹块菜单（见 slashMenu）。
 * 批 3 起页面打开就是这个编辑器，所以不抢光标——点哪儿光标落哪儿，只想读的人不会被打扰。
 */

import { useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Placeholder } from '@tiptap/extensions';
import { docToMarkdown, markdownToDoc } from '@/services/wiki/markdownRoundtrip';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { wikiEditorExtensions } from './wikiEditorExtensions';
import { createWikiLinkSuggestion } from './wikiLinkSuggestion';
import { createSlashMenu, type SlashKind } from './slashMenu';
import { WikiEditorProvider } from './wikiEditorContext';

export function WikiEditor({ body, onChange, names, rel, fromType, onOpenPage, onSuggestingChange, kind = 'wiki' }: {
  /** 初始正文（已剥掉 frontmatter）。换页面/换编辑模式时由 key 强制重建，不做受控同步 */
  body: string;
  /** 每次改动回调一次最新正文 markdown，外壳拿它判断脏与保存 */
  onChange: (markdown: string) => void;
  /** 下面四项喂给 NodeView：`[[链接]]` 判存在与跳转、图片按当前页目录解析相对路径 */
  names: WikiNameIndex;
  rel: string;
  fromType?: WikiPageType;
  onOpenPage: (rel: string) => void;
  /** `[[` 补全与 `/` 菜单开/关：外层据此暂缓自动保存 */
  onSuggestingChange?: (active: boolean) => void;
  /** 编辑的是 wiki 正文还是输出文档：只影响 `/` 菜单给哪几项 */
  kind?: SlashKind;
}) {
  // 初始文档只在挂载时转一次：body 会随着编辑回流（外壳拿它当草稿），不冻住就是每次按键白转一遍
  const [initialDoc] = useState(() => markdownToDoc(body));
  const context = useMemo(
    () => ({ names, rel, fromType, onOpenPage }),
    [names, rel, fromType, onOpenPage],
  );

  // 补全的候选页现取：编辑器挂载一次用到底，而索引会随后台重建刷新，
  // 定死在扩展里就会补全到过期的页面名
  const pagesRef = useRef<WikiPage[]>([]);
  pagesRef.current = useMemo(() => [...names.values()].flat(), [names]);
  const suggestingRef = useRef(onSuggestingChange);
  suggestingRef.current = onSuggestingChange;
  const [suggestion] = useState(() => createWikiLinkSuggestion(
    () => pagesRef.current,
    active => suggestingRef.current?.(active),
  ));

  // 同样现取：kind 变了不该把编辑器连同文档一起重建
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const [slashMenu] = useState(() => createSlashMenu({
    getKind: () => kindRef.current,
    onActiveChange: active => suggestingRef.current?.(active),
  }));

  const editor = useEditor({
    extensions: [
      ...wikiEditorExtensions,
      suggestion,
      slashMenu,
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

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        {/* NodeView 走 portal 挂在这棵树上，context 因此能继承下去 */}
        <WikiEditorProvider value={context}>
          <EditorContent editor={editor} />
        </WikiEditorProvider>
      </div>
    </div>
  );
}
