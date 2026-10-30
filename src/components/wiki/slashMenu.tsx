/**
 * slashMenu — 输入 `/` 弹块菜单（wiki 编辑器 · 输出 tab 共用）
 *
 * @tiptap/suggestion 处理匹配与光标，shadcn Command 呈现插入菜单。
 * 两个 suggestion 同时挂在一个编辑器上，pluginKey 必须各用各的，否则后挂的会顶掉先挂的状态。
 *
 * 菜单项是公共的一张表，按页面类型（wiki 正文 / 输出文档）微调。页面名在页头当大标题（字号比正文
 * 一级标题大），正文标题给一到三级。
 */

import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { Extension, type Editor, type Range } from '@tiptap/react';
import { PluginKey, type EditorState } from '@tiptap/pm/state';
import type { ResolvedPos } from '@tiptap/pm/model';
import Suggestion, { type SuggestionProps } from '@tiptap/suggestion';
import {
  Code,
  Blocks,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Pilcrow,
  Quote,
  Sigma,
  Table as TableIcon,
  TextQuote,
  type LucideIcon,
} from 'lucide-react';
import i18n from '@/i18n';
import { requestMathBlockEdit } from './wikiEditorExtensions';
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { Separator } from '@/components/ui/separator';
import { useModuleLibraryStore } from '@/stores/moduleLibraryStore';

/** 菜单出现在哪种编辑器里：个别项只给其中一种 */
export type SlashKind = 'wiki' | 'output';

/**
 * 菜单项要用到的、编辑器之外的东西。目前只有一件：「引用」得弹来源搜索，
 * 而弹层归 WikiEditor 持有（局部 state），菜单项自己弹不出来，只能发一声请求。
 */
export interface SlashContext {
  requestCite: () => void;
}

type SlashItemId = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'blockquote' | 'horizontalRule' | 'bulletList' | 'orderedList'
  | 'taskList' | 'codeBlock' | 'table' | 'image' | 'mathBlock' | 'moduleLibrary' | 'interactiveModule' | 'cite' | 'wikiLink';
type SlashGroup = 'text' | 'list' | 'block' | 'relation';

/** 表里存的定义：显示名与说明取 editor 文案 slash.items.<id>，分组名取 slash.groups.<group> */
interface SlashItemDef {
  id: SlashItemId;
  /** 分组，同组的项必须在表里相邻（菜单按相邻关系断组） */
  group: SlashGroup;
  icon: LucideIcon;
  /** 中文别名 + 英文名 + 拼音首字母，三种打法都能搜到 */
  keywords: string[];
  /** 不写就是两种编辑器都给 */
  kinds?: SlashKind[];
  run: (editor: Editor, range: Range, ctx: SlashContext) => void;
}

/** 交给菜单的项：显示文字在取用时按当前语言翻好 */
export interface SlashItem extends Omit<SlashItemDef, 'group'> {
  title: string;
  description: string;
  /** 分组标题 */
  group: string;
  /** 中英两种显示名都能搜到 */
  titles: string[];
}

function resolveItem(def: SlashItemDef): SlashItem {
  const titleKey = `editor:slash.items.${def.id}.title` as const;
  return {
    ...def,
    title: i18n.t(titleKey),
    description: i18n.t(`editor:slash.items.${def.id}.description`),
    group: i18n.t(`editor:slash.groups.${def.group}`),
    titles: [i18n.t(titleKey, { lng: 'zh' }), i18n.t(titleKey, { lng: 'en' })],
  };
}

/** 每项都先把 `/查询词` 删掉再落内容，不然会剩一截命令文本在正文里 */
function chain(editor: Editor, range: Range) {
  return editor.chain().focus().deleteRange(range);
}

/** 空的块级公式：包裹形式与 MathView 的 wrapMath 一致 */
const EMPTY_MATH_BLOCK = '$$\n\n$$';

const SLASH_ITEMS: SlashItemDef[] = [
  {
    id: 'paragraph',
    group: 'text',
    icon: Pilcrow,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['正文', '段落', 'text', 'zw', 'dl', 'paragraph', 'plain'],
    run: (editor, range) => chain(editor, range).setParagraph().run(),
  },
  {
    id: 'heading1',
    group: 'text',
    icon: Heading1,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['h1', '标题1', 'bt1', '标题', 'bt', 'heading', 'heading 1'],
    run: (editor, range) => chain(editor, range).setHeading({ level: 1 }).run(),
  },
  {
    id: 'heading2',
    group: 'text',
    icon: Heading2,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['h2', '标题2', 'bt2', '标题', 'bt', 'heading', 'heading 2'],
    run: (editor, range) => chain(editor, range).setHeading({ level: 2 }).run(),
  },
  {
    id: 'heading3',
    group: 'text',
    icon: Heading3,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['h3', '标题3', 'bt3', '标题', 'bt', 'heading', 'heading 3'],
    run: (editor, range) => chain(editor, range).setHeading({ level: 3 }).run(),
  },
  {
    id: 'blockquote',
    // 只是排版成引述格式，不带出处；「引用」这个名字留给带出处的那一项（见下方「关联」组），两个同名会点错
    group: 'text',
    icon: Quote,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['引述', 'quote', 'blockquote', 'ys'],
    run: (editor, range) => chain(editor, range).toggleBlockquote().run(),
  },
  {
    id: 'horizontalRule',
    group: 'text',
    icon: Minus,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['分割线', '分隔线', 'hr', 'divider', 'fgx', 'separator', 'line'],
    run: (editor, range) => chain(editor, range).setHorizontalRule().run(),
  },
  {
    id: 'bulletList',
    group: 'list',
    icon: List,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['无序', '列表', 'bullet', 'wx', 'lb', 'list', 'unordered'],
    run: (editor, range) => chain(editor, range).toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    group: 'list',
    icon: ListOrdered,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['有序', '编号', 'number', 'yx', 'numbered', 'ordered'],
    run: (editor, range) => chain(editor, range).toggleOrderedList().run(),
  },
  {
    id: 'taskList',
    group: 'list',
    icon: ListTodo,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['待办', '任务', 'todo', 'task', 'db', 'checklist', 'checkbox'],
    run: (editor, range) => chain(editor, range).toggleTaskList().run(),
  },
  {
    id: 'codeBlock',
    group: 'block',
    icon: Code,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['代码', 'code', 'dm', 'codeblock', 'snippet'],
    run: (editor, range) => chain(editor, range).toggleCodeBlock().run(),
  },
  {
    id: 'table',
    group: 'block',
    icon: TableIcon,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['表格', 'table', 'bg', 'grid'],
    run: (editor, range) =>
      chain(editor, range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'image',
    group: 'block',
    icon: ImageIcon,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['图片', 'image', 'img', 'tp', 'picture', 'photo'],
    run: (editor, range) => {
      chain(editor, range).run();
      openImagePrompt(editor);
    },
  },
  {
    id: 'mathBlock',
    group: 'block',
    icon: Sigma,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['公式', 'math', 'latex', 'gs', 'equation', 'formula'],
    run: (editor, range) => {
      // 插完直接进源码编辑态：新公式一定要打字，不该再要求用户双击一次
      requestMathBlockEdit();
      chain(editor, range)
        .insertContent({ type: 'mathBlock', attrs: { raw: EMPTY_MATH_BLOCK } })
        .run();
    },
  },
  {
    id: 'moduleLibrary',
    group: 'block',
    icon: LayoutGrid,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['模块库', '组件', '组件库', '模块', 'mkk', 'zj', 'library', 'component', 'module'],
    // 先把 `/查询词` 删掉再弹模块库：选中的组件落在这里
    run: (editor, range) => { chain(editor, range).run(); useModuleLibraryStore.getState().openFor(editor); },
  },
  {
    id: 'interactiveModule',
    group: 'block',
    icon: Blocks,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['自定义', '交互', '模块', 'react', 'jsx', 'embed', 'widget', 'jh', 'mk', 'module', 'interactive', 'custom'],
    run: (editor, range) => chain(editor, range).insertContent([
      { type: 'interactiveModule', attrs: { format: 'react' } }, { type: 'paragraph' },
    ]).run(),
  },
  {
    id: 'cite',
    group: 'relation',
    icon: TextQuote,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['引用', '引用段落', '出处', '摘录', 'cite', 'quote', 'yy', 'cc', 'reference', 'citation'],
    // 总结、概念、实体、研究笔记都能引：哪只编辑器里写着，引用块就落在哪只编辑器的光标处
    // 先把 `/查询词` 删掉再弹来源搜索：引用块落在这里
    run: (editor, range, ctx) => { chain(editor, range).run(); ctx.requestCite(); },
  },
  {
    id: 'wikiLink',
    group: 'relation',
    icon: Link2,
    // i18n-exception: 搜索别名，中英文关键词任何界面下都能搜到
    keywords: ['链接', '页面', 'link', 'page', 'lj', 'wiki', 'wikilink'],
    // 只把 `[[` 打进去，剩下的交给 wikiLinkSuggestion 接管
    run: (editor, range) => chain(editor, range).insertContent('[[').run(),
  },
];

/** 一项能被搜到的全部文本 */
function haystack(item: SlashItem): string[] {
  return [...item.titles.map(t => t.toLowerCase()), ...item.keywords.map(k => k.toLowerCase())];
}

/** 光标所在的上下文：有些块放进某些位置存不回 Markdown，干脆不给插 */
export interface SlashPlace {
  /** 光标在有序列表里：模块在有序列表项里往返会坏（列表解析器的缩进问题），不出「自定义模块」 */
  inOrderedList?: boolean;
}

/** 候选匹配与排序（导出供测试钉住口径） */
export function filterSlashItems(query: string, kind: SlashKind, place: SlashPlace = {}): SlashItem[] {
  const pool = SLASH_ITEMS
    .filter(item => !item.kinds || item.kinds.includes(kind))
    .filter(item => !(place.inOrderedList && (item.id === 'interactiveModule' || item.id === 'moduleLibrary')))
    .map(resolveItem);
  const q = query.trim().toLowerCase();
  if (!q) return pool;
  const hit = pool.filter(item => haystack(item).some(text => text.includes(q)));
  // 前缀命中排前面；同档保持表里的分组顺序（Array.prototype.sort 是稳定的）
  const rank = (item: SlashItem) => (haystack(item).some(text => text.startsWith(q)) ? 0 : 1);
  return hit.slice().sort((a, b) => rank(a) - rank(b));
}

function SlashMenuList({ items, active, query, onActiveChange, onPick }: {
  items: SlashItem[];
  active: number;
  query: string;
  onActiveChange: (index: number) => void;
  onPick: (item: SlashItem) => void;
}) {
  const { t } = useTranslation('editor');
  const groups: { heading: string; items: SlashItem[] }[] = [];
  for (const item of items) {
    const previous = groups[groups.length - 1];
    if (previous?.heading === item.group) previous.items.push(item);
    else groups.push({ heading: item.group, items: [item] });
  }

  return (
    <Command
      label={t('slash.label')}
      shouldFilter={false}
      value={items[active]?.id ?? ''}
      onValueChange={value => {
        const index = items.findIndex(item => item.id === value);
        if (index >= 0 && index !== active) onActiveChange(index);
      }}
      onMouseDown={event => event.preventDefault()}
      className="h-auto w-80 max-w-[calc(100vw-1rem)] border border-border shadow-xl"
    >
      <div className="flex items-center gap-2 px-3 py-2.5 text-meta">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-xs bg-muted font-mono text-muted-foreground">/</span>
        <span className="min-w-0 truncate text-muted-foreground">{query || t('slash.filterHint')}</span>
      </div>
      <Separator />
      <CommandList aria-label={t('slash.label')} className="max-h-[min(320px,50vh)]">
        <CommandEmpty className="px-4 text-meta text-muted-foreground">{t('slash.empty')}</CommandEmpty>
        {groups.map((group, groupIndex) => (
          <CommandGroup key={`${group.heading}-${groupIndex}`} heading={group.heading}>
            {group.items.map(item => {
              const Icon = item.icon;
              return (
                <CommandItem
                  key={item.id}
                  value={item.id}
                  onSelect={() => onPick(item)}
                  // 保留正文选区，插入仍发生在输入 / 的位置。
                  onMouseDown={event => { event.preventDefault(); onPick(item); }}
                  className="gap-3 rounded-lg px-2 py-2"
                >
                  <Icon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-muted-foreground group-data-[selected=true]/command-item:text-foreground"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">{item.title}</span>
                    <span className="block truncate text-meta text-muted-foreground">{item.description}</span>
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
      <Separator />
      <div className="flex gap-3 px-3 py-2 text-tiny text-muted-foreground">
        <span><kbd>↑↓</kbd> {t('slash.select')}</span>
        <span><kbd>↵</kbd> {t('slash.insert')}</span>
        <span className="ml-auto"><kbd>Esc</kbd> {t('common.close')}</span>
      </div>
    </Command>
  );
}

// ── 图片路径输入 ──────────────────────────────────────────────────────────

function ImagePrompt({ onSubmit, onCancel }: {
  onSubmit: (src: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('editor');
  const [value, setValue] = useState('');

  return (
    <div className="rounded-lg border border-border bg-background p-2 shadow-lg">
      <input
        autoFocus
        value={value}
        placeholder={t('slash.imagePrompt')}
        spellCheck={false}
        onChange={e => setValue(e.target.value)}
        onBlur={onCancel}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); onSubmit(value.trim()); }
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
        }}
        className="w-[260px] rounded-md border border-border bg-hover px-2 py-1 text-xs outline-none"
      />
    </div>
  );
}

/** 光标处的屏幕位置：浮层贴着它出，和菜单一个落点 */
function caretRect(editor: Editor): DOMRect | null {
  try {
    const { top, right, bottom, left } = editor.view.coordsAtPos(editor.state.selection.from);
    return new DOMRect(left, top, right - left, bottom - top);
  } catch {
    return null;
  }
}

/** 本地文件选择器是后续批次的事，这一批先只收一行路径 */
function openImagePrompt(editor: Editor) {
  const container = document.createElement('div');
  container.style.position = 'fixed';
  container.style.zIndex = '50';
  const rect = caretRect(editor);
  if (rect) {
    container.style.left = `${rect.left}px`;
    container.style.top = `${rect.bottom + 4}px`;
  }
  document.body.appendChild(container);
  const root = createRoot(container);

  // 回车提交后 focus 会把输入框的 blur 也带出来，close 得挡住第二次
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    // unmount 不能在自己的事件回调里同步调用，排到下一拍
    setTimeout(() => { root.unmount(); container.remove(); }, 0);
    editor.commands.focus();
  };

  root.render(
    <ImagePrompt
      onCancel={close}
      onSubmit={src => {
        if (src) editor.chain().focus().insertContent({ type: 'image', attrs: { src, alt: '' } }).run();
        close();
      }}
    />,
  );
}

// ── 扩展 ──────────────────────────────────────────────────────────────────

/** 代码块里的 `/` 是代码本身（路径、正则、注释），不能拿去当命令 */
function inCodeBlock($from: ResolvedPos): boolean {
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'codeBlock') return true;
  }
  return false;
}

/**
 * `/` 只在行首或空格后才算命令：句子中间的斜杠（如 `and/or`）不该弹菜单。
 * 导出供测试钉住口径。
 */
export function allowSlashAt(state: EditorState, from: number): boolean {
  const $from = state.doc.resolve(from);
  if (inCodeBlock($from)) return false;
  if ($from.parentOffset === 0) return true;
  return /^\s?$/.test(state.doc.textBetween(from - 1, from, '\n', '\n'));
}

export function createSlashMenu({ getKind, onActiveChange = () => {}, onCite = () => {} }: {
  /** 现取而不是配置时定死：编辑器挂载一次用到底 */
  getKind: () => SlashKind;
  /** 菜单开/关：外层据此暂缓自动保存，免得半截的 `/` 命令进 git */
  onActiveChange?: (active: boolean) => void;
  /** 「引用」被选中：来源搜索弹窗在 WikiEditor 那边，这里只把请求转出去 */
  onCite?: () => void;
}) {
  return Extension.create({
    name: 'slashMenu',

    addProseMirrorPlugins() {
      let container: HTMLDivElement | null = null;
      let root: Root | null = null;
      let items: SlashItem[] = [];
      let active = 0;
      let query = '';
      let pick: (item: SlashItem) => void = () => {};

      const place = (rect: DOMRect | null | undefined) => {
        if (!container || !rect) return;
        container.style.left = `${rect.left}px`;
        container.style.top = `${rect.bottom + 4}px`;
      };

      const draw = () => {
        root?.render(<SlashMenuList
          items={items}
          active={active}
          query={query}
          onActiveChange={index => { active = index; draw(); }}
          onPick={item => pick(item)}
        />);
      };

      const close = () => {
        root?.unmount();
        container?.remove();
        root = null;
        container = null;
        onActiveChange(false);
      };

      return [
        Suggestion<SlashItem, SlashItem>({
          editor: this.editor,
          // 与 `[[` 补全共存，各自的状态不能挤在同一个 key 上
          pluginKey: new PluginKey('slashMenu'),
          char: '/',
          startOfLine: false,
          // 命令词里没有空格：打完一个词还不匹配就该收起来
          allowSpaces: false,
          allowedPrefixes: [' '],
          allow: ({ state, range }) => allowSlashAt(state, range.from),
          items: ({ query, editor }) => filterSlashItems(query, getKind(), { inOrderedList: editor.isActive('orderedList') }),

          command: ({ editor, range, props: item }) =>
            item.run(editor, range, { requestCite: onCite }),

          render: () => ({
            onStart: props => {
              items = props.items;
              query = props.query;
              active = 0;
              pick = item => props.command(item);
              container = document.createElement('div');
              container.style.position = 'fixed';
              container.style.zIndex = '50';
              document.body.appendChild(container);
              root = createRoot(container);
              onActiveChange(true);
              draw();
              place(props.clientRect?.());
            },

            onUpdate: (props: SuggestionProps<SlashItem, SlashItem>) => {
              items = props.items;
              query = props.query;
              // 列表变了就把高亮收回第一条，免得指向一条已经不在列表里的
              active = 0;
              pick = item => props.command(item);
              draw();
              place(props.clientRect?.());
            },

            onKeyDown: ({ event }) => {
              if (event.key === 'Escape') { close(); return true; }
              if (items.length === 0) return false;
              if (event.key === 'ArrowDown') {
                active = (active + 1) % items.length;
                draw();
                return true;
              }
              if (event.key === 'ArrowUp') {
                active = (active - 1 + items.length) % items.length;
                draw();
                return true;
              }
              if (event.key === 'Enter') {
                pick(items[active]);
                return true;
              }
              return false;
            },

            onExit: close,
          }),
        }),
      ];
    },
  });
}
