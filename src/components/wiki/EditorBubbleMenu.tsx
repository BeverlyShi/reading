/**
 * EditorBubbleMenu — 选中文本时浮出的行内工具条（wiki 编辑器 · 输出 tab 共用）
 *
 * 与 `/` 菜单（slashMenu）互补：那个管「另起一个块」，这个管「改已经选中的这一段」。
 * 「AI 伴读」恒排最后（给了 onAskAi 才出，即桌面 app 里）：把选中的这段带进助手输入框，见 services/aiCompanion。
 * 「引用」恒排第一（给了 onCite 才出）：把选中的这一段作为引用块落进总结——选取态里直接插进
 * 正在写的那篇，否则 WikiEditor 展开「引用到…」菜单；加粗、斜体、链接三项两种编辑器都给。
 * 最左边是「块类型」（BlockTypePicker，飞书式格子面板：正文 / 标题 / 列表 / 引述 / 代码块互换），表格里不出。
 * 菜单项是一张表，按 kind 过滤（同 slashMenu 的口径）。只读页没有这只菜单，「引用」在 ReadOnlySelectionBar。
 *
 * 浮层的定位交给 Tiptap 的 BubbleMenu（@tiptap/react/menus），这里只画样子：选区空、
 * 编辑器只读时不挂；`[[` 补全/`/` 菜单正开着（suppressed）时只隐藏，免得两个弹层叠一起。
 */

import { Fragment, useMemo } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu, type BubbleMenuProps } from '@tiptap/react/menus';
import { NodeSelection } from '@tiptap/pm/state';
import { CellSelection } from '@tiptap/pm/tables';
import { Bold, Italic, Link2, type LucideIcon, Strikethrough, TextQuote, Trash2 } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { AiCompanionIcon } from '@/components/agent/AiCompanionIcon';
import { KEEP_AGENT_OPEN } from '@/services/aiCompanion';
import type { SlashKind } from './slashMenu';
import { BlockTypePicker, canPickBlockType } from './BlockTypePicker';
import { IMAGE_SIZES, isImageSize, type ImageSize } from '@/services/wiki/imageSize';

type ShouldShow = NonNullable<BubbleMenuProps['shouldShow']>;

/** 编辑器有焦点（或焦点就在菜单里）才出：两只菜单同一个口径 */
function hasFocus({ view, element }: Parameters<ShouldShow>[0]): boolean {
  return view.hasFocus() || element.contains(document.activeElement);
}

/**
 * 只认选中的字：整行整列 / 一片格子（归表格工具条）、点选的图片公式（归下面的删除条）都不出，
 * 否则两只浮层叠在一起。其余与 Tiptap 默认口径一致：空选区、选中的全是空段落也不出。
 */
const showForText: ShouldShow = props => {
  const { state, from, to } = props;
  if (!props.editor.isEditable) return false;
  const { selection } = state;
  if (selection instanceof CellSelection || selection instanceof NodeSelection) return false;
  if (selection.empty || !state.doc.textBetween(from, to).length) return false;
  return hasFocus(props);
};

/** 菜单项要用到的、编辑器之外的东西（与 slashMenu 的 SlashContext 同一个意思） */
export interface BubbleContext {
  cite: () => void;
}

export interface BubbleItem {
  id: string;
  /** editor 文案 bubble.<labelKey>，渲染时再翻 */
  labelKey: 'cite' | 'bold' | 'italic' | 'strike' | 'link';
  icon: LucideIcon;
  /** 不写就是没有激活态（像「链接」这种一次性动作） */
  isActive?: (editor: Editor) => boolean;
  /** 不写就是两种编辑器都给 */
  kinds?: SlashKind[];
  run: (editor: Editor, ctx: BubbleContext) => void;
}

const BUBBLE_ITEMS: BubbleItem[] = [
  {
    id: 'cite',
    labelKey: 'cite',
    icon: TextQuote,
    // 引用块怎么造、落到哪都在 WikiEditor（要用到页面 rel 与选取态），这里只把请求转出去
    run: (_editor, ctx) => ctx.cite(),
  },
  {
    id: 'bold',
    labelKey: 'bold',
    icon: Bold,
    isActive: editor => editor.isActive('bold'),
    run: editor => editor.chain().focus().toggleBold().run(),
  },
  {
    id: 'italic',
    labelKey: 'italic',
    icon: Italic,
    isActive: editor => editor.isActive('italic'),
    run: editor => editor.chain().focus().toggleItalic().run(),
  },
  {
    id: 'strike',
    labelKey: 'strike',
    icon: Strikethrough,
    isActive: editor => editor.isActive('strike'),
    run: editor => editor.chain().focus().toggleStrike().run(),
  },
  {
    id: 'wikiLink',
    labelKey: 'link',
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
];

/** 这种编辑器里出哪几项（导出供测试钉住口径） */
export function bubbleItems(kind: SlashKind): BubbleItem[] {
  return BUBBLE_ITEMS.filter(item => !item.kinds || item.kinds.includes(kind));
}

export function EditorBubbleMenu({ editor, kind, suppressed = false, onCite, onAskAi }: {
  /** 编辑器还没挂好就给 null，这里自己兜住 */
  editor: Editor | null;
  /** 编辑的是 wiki 正文还是输出文档：决定出哪几项 */
  kind: SlashKind;
  /** `[[` 补全或 `/` 菜单正开着：让位，两个弹层不叠在一起 */
  suppressed?: boolean;
  /** 「引用」被点；不给（待审查页，块 id 写不进去）就不出这一项 */
  onCite?: () => void;
  /** 「AI 伴读」被点；不给（不在桌面 app 里）就不出这一项 */
  onAskAi?: () => void;
}) {
  const { t } = useTranslation('editor');
  // 激活态要跟着每次事务重算，不然点完加粗按钮的高亮不亮
  const items = bubbleItems(kind).filter(item => item.id !== 'cite' || onCite);
  const active = useEditorState({
    editor,
    selector: ({ editor: instance }) =>
      instance ? items.map(item => item.isActive?.(instance) ?? false) : [],
  });

  const pickType = useEditorState({ editor, selector: ({ editor: instance }) => !!instance && canPickBlockType(instance) });

  // 工具条左缘对齐选区起点、横向夹在正文栏里：居中摆时选区一靠左，宽工具条就压到左边的目录上。
  // 对象要稳定——每次换新的，BubbleMenu 会每次渲染都往编辑器里派一遍更新
  const options = useMemo(() => {
    let boundary: Element | undefined;
    try { boundary = editor?.view.dom; } catch { /* 视图还没挂上：退回默认（视口） */ }
    return { placement: 'top-start' as const, shift: boundary ? { boundary, padding: 0 } : true };
  }, [editor]);

  // 只读或还锁着（正文在后台解析）时也照样挂上，靠 shouldShow 不出：挂载会注册插件、重建编辑器全部插件视图，
  // 等开锁后再挂就落在用户第一下打字上（开锁不派事务，这里要到下一次事务才重渲）
  if (!editor) return null;

  return (
    <BubbleMenu
      editor={editor}
      shouldShow={showForText}
      options={options}
      // 卸载会注销插件、重建全部 plugin view，连带关闭刚打开的补全菜单并丢失焦点。
      style={{ display: suppressed ? 'none' : undefined }}
      className="flex items-center gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg"
    >
      {/* 子面板出现时 150ms 淡入（motion-enter），包一层同样的 flex + gap，间距与原来一致 */}
      {pickType && (
        <div className="motion-enter flex items-center gap-0.5">
          <BlockTypePicker editor={editor} />
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
        </div>
      )}
      {items.map((item, i) => {
        const Icon = item.icon;
        const on = active?.[i] ?? false;
        const label = t(`bubble.${item.labelKey}`);

        return (
          <Fragment key={item.id}>
          <button
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={item.isActive ? on : undefined}
            // mousedown 会把编辑器的选区抢走，拦住才不会点一下就丢了要格式化的那段
            onMouseDown={e => e.preventDefault()}
            onClick={() => item.run(editor, { cite: () => onCite?.() })}
            className={`flex h-6 items-center gap-1 rounded-md px-2 text-xs transition-colors ${
              on ? 'bg-muted text-foreground' : 'text-foreground hover:bg-muted'
            } ${item.id === 'cite' ? 'font-semibold' : ''}`}
          >
            <Icon className="size-3" />

            {label}
          </button>
          {/* 「引用」与格式那几项分开：一个是把这段带走，一个是改这段的样子 */}
          {item.id === 'cite' && i < items.length - 1 && <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />}
          </Fragment>
        );
      })}
      {onAskAi && (
        <>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
          <button
            type="button"
            {...KEEP_AGENT_OPEN}
            title={t('bubble.ask')}
            onMouseDown={e => e.preventDefault()}
            onClick={onAskAi}
            className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-foreground transition-colors hover:bg-muted"
          >
            <AiCompanionIcon />
            {t('bubble.ask')}
          </button>
        </>
      )}
    </BubbleMenu>
  );
}

// ── 图片、公式：点选后出的删除条 ─────────────────────────────────────────────

/** 点选后能整块删的东西 → 删完提示里怎么称呼它（editor 文案 media.<值>） */
const MEDIA_LABEL: Record<string, 'image' | 'math'> = {
  image: 'image',
  mathInline: 'math',
  mathBlock: 'math',
};

function selectedMedia(editor: Editor): 'image' | 'math' | null {
  const { selection } = editor.state;
  return selection instanceof NodeSelection ? MEDIA_LABEL[selection.node.type.name] ?? null : null;
}

const showForMedia: ShouldShow = props => {
  const { selection } = props.state;
  return props.editor.isEditable && selection instanceof NodeSelection && selection.node.type.name in MEDIA_LABEL && hasFocus(props);
};

/**
 * 点选图片 / 公式时浮出的小条，只有「删除」：这类东西没有字可选，光靠 ⌫ 用户不知道能删。
 * 删完给一条可撤销的提示，撤销就是编辑器自己的 undo（与 ⌘Z 同一条历史）。
 */
export function MediaBubbleMenu({ editor }: { editor: Editor | null }) {
  const { t } = useTranslation('editor');
  // 选中的是图片时多一组「小 / 中 / 大」，当前档高亮；没设过尺寸（原图大小）就都不亮
  const imageSize = useEditorState({
    editor,
    selector: ({ editor: instance }) => {
      const sel = instance?.state.selection;
      if (!(sel instanceof NodeSelection) || sel.node.type.name !== 'image') return undefined;
      return isImageSize(sel.node.attrs.size) ? sel.node.attrs.size : null;
    },
  });
  if (!editor) return null;

  const setSize = (size: ImageSize) => {
    editor.chain().focus().updateAttributes('image', { size }).run();
  };

  const remove = () => {
    const media = selectedMedia(editor);
    if (!media || !editor.chain().focus().deleteSelection().run()) return;
    toast(i18n.t(`editor:media.deleted.${media}`), {
      action: { label: i18n.t('editor:common.undo'), onClick: () => { if (!editor.isDestroyed) editor.chain().focus().undo().run(); } },
    });
  };

  return (
    <BubbleMenu
      editor={editor}
      pluginKey="mediaBubbleMenu"
      shouldShow={showForMedia}
      className="flex items-center gap-1 rounded-lg border border-border bg-background p-1 shadow-lg"
    >
      {imageSize !== undefined && (
        <div className="motion-enter flex items-center gap-1">
          <div role="group" aria-label={t('media.sizeLabel')} className="flex items-center gap-0.5 rounded-md bg-muted p-0.5">
            {IMAGE_SIZES.map(size => (
              <button
                key={size}
                type="button"
                aria-pressed={imageSize === size}
                title={t(`media.sizeTitle.${size}`)}
                onMouseDown={e => e.preventDefault()}
                onClick={() => setSize(size)}
                className={`h-5 min-w-7 rounded-sm px-1.5 text-xs transition-colors ${imageSize === size ? 'bg-background font-semibold text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {t(`media.size.${size}`)}
              </button>
            ))}
          </div>
          <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
        </div>
      )}
      <button
        type="button"
        title={t('media.deleteTitle')}
        aria-label={t('common.delete')}
        onMouseDown={e => e.preventDefault()}
        onClick={remove}
        className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-destructive transition-colors hover:bg-destructive/10"
      >
        <Trash2 className="size-3" />
        {t('common.delete')}
      </button>
    </BubbleMenu>
  );
}
