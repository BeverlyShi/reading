/**
 * EditorBubbleMenu — 选中文本时浮出的行内工具条（wiki 编辑器 · 输出 tab 共用）
 *
 * 与 `/` 菜单（slashMenu）互补：那个管「另起一个块」，这个管「改已经选中的这一段」。
 * 加粗、斜体、链接三项两种编辑器都给；「补出处」只给输出文档——给选中的字补一个出处角标，
 * 选中的字本身一个都不改。菜单项是一张表，按 kind 过滤（同 slashMenu 的口径）。
 *
 * 浮层的定位交给 Tiptap 的 BubbleMenu（@tiptap/react/menus），这里只画样子：选区空、
 * 编辑器只读时不挂；`[[` 补全/`/` 菜单正开着（suppressed）时只隐藏，免得两个弹层叠一起。
 */

import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { Bold, Italic, Link2, Quote, type LucideIcon } from 'lucide-react';
import type { SlashKind } from './slashMenu';

/** 菜单项要用到的、编辑器之外的东西（与 slashMenu 的 SlashContext 同一个意思） */
export interface BubbleContext {
  requestCite: () => void;
}

export interface BubbleItem {
  id: string;
  label: string;
  icon: LucideIcon;
  /** 不写就是没有激活态（像「链接」这种一次性动作） */
  isActive?: (editor: Editor) => boolean;
  /** 不写就是两种编辑器都给 */
  kinds?: SlashKind[];
  run: (editor: Editor, ctx: BubbleContext) => void;
}

const BUBBLE_ITEMS: BubbleItem[] = [
  {
    id: 'bold',
    label: '加粗',
    icon: Bold,
    isActive: editor => editor.isActive('bold'),
    run: editor => editor.chain().focus().toggleBold().run(),
  },
  {
    id: 'italic',
    label: '斜体',
    icon: Italic,
    isActive: editor => editor.isActive('italic'),
    run: editor => editor.chain().focus().toggleItalic().run(),
  },
  {
    id: 'wikiLink',
    label: '链接',
    icon: Link2,
    // 选中的字就是查询词：连同 `[[` 一起替换回去，剩下的交给 wikiLinkSuggestion 接管。
    // 不在选区末尾插 `[[`——那样查询词还得用户自己再打一遍。
    run: editor => {
      const query = editor.state.doc.textBetween(
        editor.state.selection.from,
        editor.state.selection.to,
        '\n',
        ' ',
      );
      editor.chain().focus().insertContent(`[[${query}`).run();
    },
  },
  {
    id: 'citeParagraph',
    label: '补出处',
    icon: Quote,
    // 选中的字一个都不改，只在句尾添一个角标（落地在 WikiEditor，这里只把搜索器请出来）
    kinds: ['output'],
    run: (_editor, ctx) => ctx.requestCite(),
  },
];

/** 这种编辑器里出哪几项（导出供测试钉住口径） */
export function bubbleItems(kind: SlashKind): BubbleItem[] {
  return BUBBLE_ITEMS.filter(item => !item.kinds || item.kinds.includes(kind));
}

export function EditorBubbleMenu({ editor, kind, suppressed = false, onCiteParagraph = () => {} }: {
  /** 编辑器还没挂好就给 null，这里自己兜住 */
  editor: Editor | null;
  /** 编辑的是 wiki 正文还是输出文档：决定出哪几项 */
  kind: SlashKind;
  /** `[[` 补全或 `/` 菜单正开着：让位，两个弹层不叠在一起 */
  suppressed?: boolean;
  /** 「补出处」被点：弹层在 WikiEditor 那边，这里只把请求转出去 */
  onCiteParagraph?: () => void;
}) {
  // 激活态要跟着每次事务重算，不然点完加粗按钮的高亮不亮
  const active = useEditorState({
    editor,
    selector: ({ editor: instance }) =>
      instance ? bubbleItems(kind).map(item => item.isActive?.(instance) ?? false) : [],
  });

  if (!editor || !editor.isEditable) return null;

  const items = bubbleItems(kind);

  return (
    <BubbleMenu
      editor={editor}
      // 卸载会注销插件、重建全部 plugin view，连带关闭刚打开的补全菜单并丢失焦点。
      style={{ display: suppressed ? 'none' : undefined }}
      className="flex items-center gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg"
    >
      {items.map((item, i) => {
        const Icon = item.icon;
        const on = active?.[i] ?? false;

        return (
          <button
            key={item.id}
            type="button"
            title={item.label}
            aria-label={item.label}
            aria-pressed={item.isActive ? on : undefined}
            // mousedown 会把编辑器的选区抢走，拦住才不会点一下就丢了要格式化的那段
            onMouseDown={e => e.preventDefault()}
            onClick={() => item.run(editor, { requestCite: onCiteParagraph })}
            className={`flex h-6 items-center gap-1 rounded-md px-2 text-[12px] transition-colors ${
              on ? 'bg-muted font-medium text-foreground' : 'text-foreground hover:bg-muted'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {item.label}
          </button>
        );
      })}
    </BubbleMenu>
  );
}
