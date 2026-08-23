/**
 * SlashMenu.tsx — 写作卡片的「/ 方块菜单」（画布交互重构 · 批 1；批 2 接入组件库）
 *
 * 三件事装在一个文件里，因为它们是同一个东西的两半：
 *   ① SLASH_ITEMS：内置方块清单（文本族 + 图片 / 音频 / 视频三个媒体方块）；
 *   ② createSlashMenuExtension：基于 @tiptap/suggestion 的 TipTap 扩展，负责「打了 /」这件事；
 *   ③ SlashMenu：浮层本体。
 *
 * 浮层用 createPortal 挂到 document.body、按 clientRect 的**屏幕坐标** fixed 定位：
 * 卡片活在 React Flow 的 transform 里，菜单若跟着卡片渲染，画布一缩放菜单就跟着缩，
 * 字会糊、命中区会偏。挂在 body 上则完全不吃画布 transform。
 *
 * 批 2 起清单不再是常量：末尾追加「组件库」分组，项来自 componentLibraryStore（读 getState，
 * 因为 suggestion 的 items 回调不在 React 里）。组件项不能就地插入——要先弹数据表单，
 * 所以它走 onPickComponent 交回卡片，由卡片决定什么时候真正插进文档。
 */
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Extension, type Editor, type Range } from '@tiptap/react';
import Suggestion, { type SuggestionOptions } from '@tiptap/suggestion';
import { useComponentLibraryStore } from '@/stores/componentLibraryStore';
import { fieldsLabel, type CanvasComponent } from '@/services/canvasService';
import { insertMediaBlock } from './MediaBlockNode';

export interface SlashItem {
  id: string;
  title: string;
  /** 右侧灰字：一句话说清这个方块是什么 */
  hint: string;
  /** 过滤用的额外关键词（中文标题之外，允许拼音首字母 / 英文名命中） */
  keywords: string[];
  /** 应用这个方块：先删掉触发文本（含 /），再改块类型。组件项没有 run（见 component）。 */
  run?: (editor: Editor, range: Range) => void;
  /** 组件项：库里的那个组件。选中后先弹数据表单，填完才插入。 */
  component?: CanvasComponent;
  /** 不可选的提示项（库是空的时候占一行，告诉用户去哪儿入库） */
  disabled?: boolean;
  /** 分组标题：同组连续项只在第一项上画一次（基本方块不分组，不带这个字段） */
  group?: string;
}

/** 分组只体现在清单顺序上（基础 → 列表 → 内容 → 结构），不画分组标题——十几项一屏看得完。 */
export const SLASH_ITEMS: SlashItem[] = [
  {
    id: 'paragraph', title: '正文', hint: '普通段落', keywords: ['zhengwen', 'text', 'p'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).setParagraph().run(),
  },
  {
    id: 'heading2', title: '小节标题', hint: '大一号的分节标题', keywords: ['h2', 'biaoti', 'heading'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 2 }).run(),
  },
  {
    id: 'heading3', title: '子标题', hint: '小节之下再分一层', keywords: ['h3', 'zibiaoti', 'heading'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).setNode('heading', { level: 3 }).run(),
  },
  {
    id: 'bulletList', title: '无序列表', hint: '并列的几点', keywords: ['list', 'liebiao', 'ul'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    id: 'orderedList', title: '有序列表', hint: '有先后的几步', keywords: ['list', 'liebiao', 'ol', 'number'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
  {
    id: 'taskList', title: '待办清单', hint: '可勾选的事项', keywords: ['todo', 'task', 'daiban'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleTaskList().run(),
  },
  {
    id: 'blockquote', title: '引文', hint: '引用别人的话', keywords: ['quote', 'yinwen', 'yinyong'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  // 三个媒体项不能就地 insertContent：得先弹系统文件选择器、拷完文件才知道 mediaId，
  // 插入由 MediaBlockNode 的 insertMediaBlock 命令在导入回来后完成（见 MediaBlockNode.tsx）
  {
    id: 'image', title: '图片', hint: '插入本地图片', keywords: ['image', 'img', 'picture', 'photo', 'tupian', '照片'],
    run: (editor, range) => insertMediaBlock(editor, 'image', range),
  },
  {
    id: 'audio', title: '音频', hint: '插入本地音频', keywords: ['audio', 'sound', 'voice', 'yinpin', '声音', '录音'],
    run: (editor, range) => insertMediaBlock(editor, 'audio', range),
  },
  {
    id: 'video', title: '视频', hint: '插入本地视频', keywords: ['video', 'movie', 'clip', 'shipin', '影片'],
    run: (editor, range) => insertMediaBlock(editor, 'video', range),
  },
  {
    id: 'table', title: '表格', hint: '3×3 起步，可加删行列', keywords: ['table', 'biaoge'],
    run: (editor, range) => editor.chain().focus().deleteRange(range)
      .insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'divider', title: '分割线', hint: '把上下文隔开', keywords: ['hr', 'divider', 'fengexian'],
    run: (editor, range) => editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
  },
];

const COMPONENT_GROUP = '组件库';

/** 库里的组件 → 菜单项。每次唤起菜单现算：入库 / 删除后不必等下次挂载就能生效。 */
export function componentSlashItems(components: CanvasComponent[]): SlashItem[] {
  if (components.length === 0) {
    return [{
      id: 'component-empty',
      title: '组件库（空）',
      hint: '去右上角「组件库」入库',
      keywords: [],
      disabled: true,
      group: COMPONENT_GROUP,
    }];
  }
  return components.map(c => ({
    id: `component:${c.id}`,
    title: c.name,
    hint: fieldsLabel(c.fields.length),
    keywords: ['zujian', 'component'],
    component: c,
    group: COMPONENT_GROUP,
  }));
}

/**
 * 按 / 后面输入的字过滤：标题包含 或 关键词前缀命中。空查询给全量。
 * 空库的提示项只在空查询时出现——用户明确在搜某个词时，塞一条不相干的灰行只是噪音。
 */
export function filterSlashItems(query: string, components: CanvasComponent[] = []): SlashItem[] {
  const q = query.trim().toLowerCase();
  const all = [...SLASH_ITEMS, ...componentSlashItems(components)];
  if (!q) return all;
  return all.filter(item => !item.disabled && (
    item.title.toLowerCase().includes(q) || item.keywords.some(k => k.startsWith(q))));
}

/** 浮层当前的样子（由扩展经回调喂给 React） */
export interface SlashMenuState {
  items: SlashItem[];
  /** 光标处的屏幕矩形（用于定位）；拿不到就不显示 */
  rect: DOMRect | null;
  /** 确认选中：把 item 交回 suggestion 插件，由它调 command 应用 */
  command: (item: SlashItem) => void;
}

export interface SlashMenuHandlers {
  onOpen: (state: SlashMenuState) => void;
  onUpdate: (state: SlashMenuState) => void;
  onClose: () => void;
  /** 返回 true = 本次按键被菜单吃掉（不落到编辑器里） */
  onKeyDown: (event: KeyboardEvent) => boolean;
  /** 选中了一个组件项：菜单这边只负责交出去，插入时机由卡片定（要先弹数据表单） */
  onPickComponent: (editor: Editor, range: Range, component: CanvasComponent) => void;
}

/**
 * 生成 / 菜单扩展。handlers 走 ref 传入而不是直接传函数：编辑器只在挂载时创建一次，
 * 直接闭包会把首帧的回调永久钉死在插件里（后续 setState 全打在旧闭包上）。
 */
export function createSlashMenuExtension(handlersRef: { current: SlashMenuHandlers | null }) {
  return Extension.create({
    name: 'slashMenu',
    addProseMirrorPlugins() {
      const options: SuggestionOptions<SlashItem, SlashItem> = {
        editor: this.editor,
        char: '/',
        // 允许行内任意位置触发（不限行首）：写到一半想插个块是常态，取实现简单者
        startOfLine: false,
        allowSpaces: false,
        items: ({ query }) => filterSlashItems(query, useComponentLibraryStore.getState().components),
        command: ({ editor, range, props }) => {
          if (props.disabled) return;
          if (props.component) {
            handlersRef.current?.onPickComponent(editor, range, props.component);
            return;
          }
          props.run?.(editor, range);
        },
        render: () => ({
          onStart: props => handlersRef.current?.onOpen({
            items: props.items, rect: props.clientRect?.() ?? null, command: props.command,
          }),
          onUpdate: props => handlersRef.current?.onUpdate({
            items: props.items, rect: props.clientRect?.() ?? null, command: props.command,
          }),
          onKeyDown: props => handlersRef.current?.onKeyDown(props.event) ?? false,
          onExit: () => handlersRef.current?.onClose(),
        }),
      };
      return [Suggestion(options)];
    },
  });
}

const MENU_WIDTH = 240;
const MENU_MAX_HEIGHT = 320;

/**
 * 浮层本体。选中项（index）由卡片持有——↑↓ 的按键在 suggestion 插件那侧被拦下，
 * 组件自己收不到，索引只能由上层统一管。
 */
export function SlashMenu({ items, index, rect, onPick }: {
  items: SlashItem[];
  index: number;
  rect: DOMRect | null;
  onPick: (item: SlashItem) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);

  // 键盘移动选中时把它滚进可视区（鼠标滚动不受影响）
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-slash-index="${index}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!rect) return null;
  // 位置每次渲染现算（clientRect 已是屏幕坐标）：下方放不下就翻到光标上方
  const style = slashMenuPosition(rect);

  return createPortal(
    <div
      ref={listRef}
      className="fixed z-[60] overflow-y-auto rounded-xl border border-border bg-popover p-1 shadow-lg"
      style={style}
      // 鼠标按下不能让编辑器失焦，否则菜单当场退出、点击落空
      onMouseDown={e => e.preventDefault()}
    >
      {items.length === 0 ? (
        <div className="px-3 py-2 text-xs text-muted-foreground">没有匹配的方块</div>
      ) : items.map((item, i) => (
        <div key={item.id}>
          {/* 分组标题：同组只在第一项之前画一次（基本方块无 group，照旧不带标题） */}
          {item.group && item.group !== items[i - 1]?.group && (
            <div className="mt-1 border-t border-border px-2.5 pb-1 pt-2 text-[11px] text-muted-foreground">
              {item.group}
            </div>
          )}
          <button
            type="button"
            data-slash-index={i}
            disabled={item.disabled}
            onClick={() => onPick(item)}
            className={`flex w-full items-baseline justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
              item.disabled
                ? 'cursor-default text-muted-foreground opacity-60'
                : i === index ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60'
            }`}
          >
            <span className="text-[13px] font-medium">{item.title}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{item.hint}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}

/** 定位：默认贴光标下方，下方空间不够则翻到上方；左右夹在视口内。 */
function slashMenuPosition(rect: DOMRect) {
  const below = window.innerHeight - rect.bottom;
  const top = below >= MENU_MAX_HEIGHT + 8 ? rect.bottom + 6 : Math.max(8, rect.top - MENU_MAX_HEIGHT - 6);
  const left = Math.min(Math.max(8, rect.left), window.innerWidth - MENU_WIDTH - 8);
  return { top, left, width: MENU_WIDTH, maxHeight: MENU_MAX_HEIGHT };
}
