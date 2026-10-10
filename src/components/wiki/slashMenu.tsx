/**
 * slashMenu — 输入 `/` 弹块菜单（wiki 编辑器 · 输出 tab 共用）
 *
 * @tiptap/suggestion 处理匹配与光标，shadcn Command 呈现插入菜单。
 * 两个 suggestion 同时挂在一个编辑器上，pluginKey 必须各用各的，否则后挂的会顶掉先挂的状态。
 *
 * 菜单项是公共的一张表，按页面类型（wiki 正文 / 输出文档）微调：wiki 页面的一级标题由页头
 * 的页面名承担，正文里再来一个 `# ` 是重复的，所以「标题 1」只给输出文档。
 */

import { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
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
import { requestMathBlockEdit } from './wikiEditorExtensions';
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from '@/components/ui/command';
import { Separator } from '@/components/ui/separator';

/** 菜单出现在哪种编辑器里：个别项只给其中一种 */
export type SlashKind = 'wiki' | 'output';

/**
 * 菜单项要用到的、编辑器之外的东西。目前只有一件：「引用」得弹来源搜索，
 * 而弹层归 WikiEditor 持有（局部 state），菜单项自己弹不出来，只能发一声请求。
 */
export interface SlashContext {
  requestCite: () => void;
}

export interface SlashItem {
  id: string;
  title: string;
  description: string;
  /** 分组标题，同组的项必须在表里相邻（菜单按相邻关系断组） */
  group: string;
  icon: LucideIcon;
  /** 中文别名 + 英文名 + 拼音首字母，三种打法都能搜到 */
  keywords: string[];
  /** 不写就是两种编辑器都给 */
  kinds?: SlashKind[];
  nativeOnly?: boolean;
  run: (editor: Editor, range: Range, ctx: SlashContext) => void;
}

/** 每项都先把 `/查询词` 删掉再落内容，不然会剩一截命令文本在正文里 */
function chain(editor: Editor, range: Range) {
  return editor.chain().focus().deleteRange(range);
}

/** 空的块级公式：包裹形式与 MathView 的 wrapMath 一致 */
const EMPTY_MATH_BLOCK = '$$\n\n$$';

const SLASH_ITEMS: SlashItem[] = [
  {
    id: 'paragraph',
    title: '正文',
    description: '普通段落',
    group: '文字',
    icon: Pilcrow,
    keywords: ['正文', '段落', 'text', 'zw', 'dl'],
    run: (editor, range) => chain(editor, range).setParagraph().run(),
  },
  {
    id: 'heading1',
    title: '标题 1',
    description: '一级标题',
    group: '文字',
    icon: Heading1,
    keywords: ['h1', '标题1', 'bt1'],
    kinds: ['output'],
    run: (editor, range) => chain(editor, range).setHeading({ level: 1 }).run(),
  },
  {
    id: 'heading2',
    title: '标题 2',
    description: '二级标题',
    group: '文字',
    icon: Heading2,
    keywords: ['h2', '标题2', 'bt2', '标题', 'bt'],
    run: (editor, range) => chain(editor, range).setHeading({ level: 2 }).run(),
  },
  {
    id: 'heading3',
    title: '标题 3',
    description: '三级标题',
    group: '文字',
    icon: Heading3,
    keywords: ['h3', '标题3', 'bt3'],
    run: (editor, range) => chain(editor, range).setHeading({ level: 3 }).run(),
  },
  {
    id: 'blockquote',
    // 只是排版成引述格式，不带出处；「引用」这个名字留给带出处的那一项（见下方「关联」组），两个同名会点错
    title: '引述',
    description: '把一段排成引述格式',
    group: '文字',
    icon: Quote,
    keywords: ['引述', 'quote', 'blockquote', 'ys'],
    run: (editor, range) => chain(editor, range).toggleBlockquote().run(),
  },
  {
    id: 'horizontalRule',
    title: '分割线',
    description: '一条横线分隔上下文',
    group: '文字',
    icon: Minus,
    keywords: ['分割线', '分隔线', 'hr', 'divider', 'fgx'],
    run: (editor, range) => chain(editor, range).setHorizontalRule().run(),
  },
  {
    id: 'bulletList',
    title: '无序列表',
    description: '带圆点的列表',
    group: '列表',
    icon: List,
    keywords: ['无序', '列表', 'bullet', 'wx', 'lb'],
    run: (editor, range) => chain(editor, range).toggleBulletList().run(),
  },
  {
    id: 'orderedList',
    title: '有序列表',
    description: '带编号的列表',
    group: '列表',
    icon: ListOrdered,
    keywords: ['有序', '编号', 'number', 'yx'],
    run: (editor, range) => chain(editor, range).toggleOrderedList().run(),
  },
  {
    id: 'taskList',
    title: '待办列表',
    description: '可勾选的清单',
    group: '列表',
    icon: ListTodo,
    keywords: ['待办', '任务', 'todo', 'task', 'db'],
    run: (editor, range) => chain(editor, range).toggleTaskList().run(),
  },
  {
    id: 'codeBlock',
    title: '代码块',
    description: '等宽字体的代码',
    group: '内容块',
    icon: Code,
    keywords: ['代码', 'code', 'dm'],
    run: (editor, range) => chain(editor, range).toggleCodeBlock().run(),
  },
  {
    id: 'table',
    title: '表格',
    description: '三行三列，带表头',
    group: '内容块',
    icon: TableIcon,
    keywords: ['表格', 'table', 'bg'],
    run: (editor, range) =>
      chain(editor, range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    id: 'image',
    title: '图片',
    description: '按路径或网址插入',
    group: '内容块',
    icon: ImageIcon,
    keywords: ['图片', 'image', 'img', 'tp'],
    run: (editor, range) => {
      chain(editor, range).run();
      openImagePrompt(editor);
    },
  },
  {
    id: 'mathBlock',
    title: '公式块',
    description: '独占一行的 LaTeX 公式',
    group: '内容块',
    icon: Sigma,
    keywords: ['公式', 'math', 'latex', 'gs'],
    run: (editor, range) => {
      // 插完直接进源码编辑态：新公式一定要打字，不该再要求用户双击一次
      requestMathBlockEdit();
      chain(editor, range)
        .insertContent({ type: 'mathBlock', attrs: { raw: EMPTY_MATH_BLOCK } })
        .run();
    },
  },
  {
    id: 'interactiveModule',
    title: '自定义模块',
    description: '嵌入 AI 生成的交互内容',
    group: '内容块',
    icon: Blocks,
    keywords: ['自定义', '交互', '模块', 'react', 'jsx', 'embed', 'widget', 'jh', 'mk'],
    nativeOnly: true,
    run: (editor, range) => chain(editor, range).insertContent([
      { type: 'interactiveModule', attrs: { format: 'react' } }, { type: 'paragraph' },
    ]).run(),
  },
  {
    id: 'cite',
    title: '引用',
    description: '从原文、总结、概念里引一段，带出处',
    group: '关联',
    icon: TextQuote,
    keywords: ['引用', '引用段落', '出处', '摘录', 'cite', 'quote', 'yy', 'cc'],
    // 粘贴接管本来就只在输出页，这个入口跟着一样
    kinds: ['output'],
    // 先把 `/查询词` 删掉再弹来源搜索：引用块落在这里
    run: (editor, range, ctx) => { chain(editor, range).run(); ctx.requestCite(); },
  },
  {
    id: 'wikiLink',
    title: '链接到页面',
    description: '插入 `[[`，接着选页面',
    group: '关联',
    icon: Link2,
    keywords: ['链接', '页面', 'link', 'page', 'lj', 'wiki'],
    // 只把 `[[` 打进去，剩下的交给 wikiLinkSuggestion 接管
    run: (editor, range) => chain(editor, range).insertContent('[[').run(),
  },
];

/** 一项能被搜到的全部文本 */
function haystack(item: SlashItem): string[] {
  return [item.title.toLowerCase(), ...item.keywords.map(k => k.toLowerCase())];
}

/** 候选匹配与排序（导出供测试钉住口径） */
export function filterSlashItems(query: string, kind: SlashKind, nativeDocument = false): SlashItem[] {
  const pool = SLASH_ITEMS.filter(item => (!item.kinds || item.kinds.includes(kind)) && (!item.nativeOnly || nativeDocument));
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
  const groups: { heading: string; items: SlashItem[] }[] = [];
  for (const item of items) {
    const previous = groups[groups.length - 1];
    if (previous?.heading === item.group) previous.items.push(item);
    else groups.push({ heading: item.group, items: [item] });
  }

  return (
    <Command
      label="插入内容"
      shouldFilter={false}
      value={items[active]?.id ?? ''}
      onValueChange={value => {
        const index = items.findIndex(item => item.id === value);
        if (index >= 0 && index !== active) onActiveChange(index);
      }}
      onMouseDown={event => event.preventDefault()}
      className="h-auto w-80 max-w-[calc(100vw-1rem)] border border-border shadow-xl"
    >
      <div className="flex items-center gap-2 px-3 py-2.5 text-[11px]">
        <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted font-mono text-muted-foreground">/</span>
        <span className="min-w-0 truncate text-muted-foreground">{query || '输入关键词筛选内容'}</span>
      </div>
      <Separator />
      <CommandList aria-label="插入内容" className="max-h-[min(320px,50vh)]">
        <CommandEmpty className="px-4 text-[11px] text-muted-foreground">没有匹配的内容，试试其他关键词</CommandEmpty>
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
                    <span className="block truncate text-[11px] text-muted-foreground">{item.description}</span>
                  </span>
                </CommandItem>
              );
            })}
          </CommandGroup>
        ))}
      </CommandList>
      <Separator />
      <div className="flex gap-3 px-3 py-2 text-[10px] text-muted-foreground">
        <span><kbd>↑↓</kbd> 选择</span>
        <span><kbd>↵</kbd> 插入</span>
        <span className="ml-auto"><kbd>Esc</kbd> 关闭</span>
      </div>
    </Command>
  );
}

// ── 图片路径输入 ──────────────────────────────────────────────────────────

function ImagePrompt({ onSubmit, onCancel }: {
  onSubmit: (src: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');

  return (
    <div className="rounded-lg border border-border bg-background p-2 shadow-lg">
      <input
        autoFocus
        value={value}
        placeholder="图片路径或网址，回车插入"
        spellCheck={false}
        onChange={e => setValue(e.target.value)}
        onBlur={onCancel}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); onSubmit(value.trim()); }
          if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
        }}
        className="w-[260px] rounded border border-border bg-muted/40 px-2 py-1 text-xs outline-none"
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

export function createSlashMenu({ getKind, isNativeDocument = () => false, onActiveChange = () => {}, onCite = () => {} }: {
  /** 现取而不是配置时定死：编辑器挂载一次用到底 */
  getKind: () => SlashKind;
  isNativeDocument?: () => boolean;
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
          items: ({ query }) => filterSlashItems(query, getKind(), isNativeDocument()),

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
