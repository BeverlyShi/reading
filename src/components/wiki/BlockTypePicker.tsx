/**
 * BlockTypePicker — 选中工具条最左边的「块类型」按钮 + 格子面板（交互对齐飞书文档）
 *
 * 按钮显示选区所在块现在是什么（T / H1 / H2 / H3 / 列表图标），点开是两排格子：上排文字类型，
 * 下排列表、引述、代码块；当前类型带底色，悬停出名字和 Markdown 写法。选区跨几段时一起换。
 * 名字复用斜杠菜单的 slash.items.<id>.title，两处叫法一致。
 * 正文标题给 H1–H3；页面名在页头当大标题，字号比正文 H1 大。
 */

import { useEffect, useRef, useState } from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { ChevronDown, Code, List, ListOrdered, ListTodo, Quote, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export type BlockTypeId = 'paragraph' | 'heading1' | 'heading2' | 'heading3' | 'bulletList' | 'orderedList' | 'taskList' | 'blockquote' | 'codeBlock';

interface BlockTypeDef {
  id: BlockTypeId;
  /** 上排文字类型 / 下排列表与块 */
  row: 'text' | 'block';
  /** 文字类型用字形，其余用图标 */
  glyph?: string;
  icon?: LucideIcon;
  /** 悬停提示里的 Markdown 写法 */
  md: string;
}

export const BLOCK_TYPES: BlockTypeDef[] = [
  { id: 'paragraph', row: 'text', glyph: 'T', md: '' },
  { id: 'heading1', row: 'text', glyph: 'H1', md: '#' },
  { id: 'heading2', row: 'text', glyph: 'H2', md: '##' },
  { id: 'heading3', row: 'text', glyph: 'H3', md: '###' },
  { id: 'bulletList', row: 'block', icon: List, md: '-' },
  { id: 'orderedList', row: 'block', icon: ListOrdered, md: '1.' },
  { id: 'taskList', row: 'block', icon: ListTodo, md: '[ ]' },
  { id: 'blockquote', row: 'block', icon: Quote, md: '>' },
  { id: 'codeBlock', row: 'block', icon: Code, md: '```' },
];

/** 选区所在块的类型：外层容器（列表、引述）优先于里面的段落 */
export function currentBlockType(editor: Editor): BlockTypeId {
  if (editor.isActive('taskList')) return 'taskList';
  if (editor.isActive('orderedList')) return 'orderedList';
  if (editor.isActive('bulletList')) return 'bulletList';
  if (editor.isActive('codeBlock')) return 'codeBlock';
  if (editor.isActive('blockquote')) return 'blockquote';
  if (editor.isActive('heading', { level: 1 })) return 'heading1';
  if (editor.isActive('heading', { level: 2 })) return 'heading2';
  if (editor.isActive('heading', { level: 3 })) return 'heading3';
  return 'paragraph';
}

const HEADING_LEVEL = { heading1: 1, heading2: 2, heading3: 3 } as const;

const LIST_COMMAND = {
  bulletList: 'toggleBulletList',
  orderedList: 'toggleOrderedList',
  taskList: 'toggleTaskList',
} as const;

/** 把选区涉及的块换成某类型 */
export function setBlockType(editor: Editor, id: BlockTypeId): void {
  const from = currentBlockType(editor);
  if (from === id) return;
  const chain = () => editor.chain().focus();
  if (id in LIST_COMMAND) {
    const cmd = LIST_COMMAND[id as keyof typeof LIST_COMMAND];
    // 列表之间互换直接换类型，保留缩进层级；不是列表的先清成正文再套
    if (from in LIST_COMMAND) chain()[cmd]().run();
    else chain().clearNodes()[cmd]().run();
    return;
  }
  if (id === 'paragraph') chain().clearNodes().run();
  else if (id in HEADING_LEVEL) chain().clearNodes().setHeading({ level: HEADING_LEVEL[id as keyof typeof HEADING_LEVEL] }).run();
  else if (id === 'blockquote') chain().clearNodes().setBlockquote().run();
  else if (id === 'codeBlock') chain().clearNodes().setCodeBlock().run();
}

/** 表格里不给换：格子里放不下标题、列表这些块，硬换会把表格拆坏 */
export function canPickBlockType(editor: Editor): boolean {
  return !editor.isActive('table');
}

function Face({ def, iconClass }: { def: BlockTypeDef; iconClass: string }) {
  if (def.glyph) return <span className="min-w-3.5 text-center text-xs font-semibold">{def.glyph}</span>;
  const Icon = def.icon!;
  return <Icon className={iconClass} />;
}

export function BlockTypePicker({ editor }: { editor: Editor }) {
  const { t } = useTranslation('editor');
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = useEditorState({ editor, selector: ({ editor: e }) => currentBlockType(e) });
  const cur = BLOCK_TYPES.find(d => d.id === current)!;
  const name = (id: BlockTypeId) => t(`slash.items.${id}.title`);

  // 选区换了（工具条跟着挪走或收起）就收起面板；点面板外、Esc 也收
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    editor.on('selectionUpdate', close);
    editor.on('blur', close);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      editor.off('selectionUpdate', close);
      editor.off('blur', close);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, editor]);

  const tile = (def: BlockTypeDef) => (
    <button
      key={def.id}
      type="button"
      aria-label={name(def.id)}
      aria-pressed={def.id === current}
      onMouseDown={e => e.preventDefault()}
      onClick={() => { setOpen(false); setBlockType(editor, def.id); }}
      className={`group relative flex h-9 items-center justify-center rounded-md border transition-colors ${
        def.id === current ? 'border-border bg-muted text-foreground' : 'border-transparent text-foreground/80 hover:bg-muted hover:text-foreground'
      }`}
    >
      <Face def={def} iconClass="size-3.5" />
      <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2 py-0.5 text-[11px] text-background group-hover:block">
        {name(def.id)}
        {def.md && <span className="ms-1.5 font-mono opacity-60">{def.md}</span>}
      </span>
    </button>
  );

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        title={`${t('bubble.blockType')} · ${name(current)}`}
        aria-label={t('bubble.blockType')}
        aria-expanded={open}
        onMouseDown={e => e.preventDefault()}
        onClick={() => setOpen(v => !v)}
        className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-foreground transition-colors hover:bg-muted ${open ? 'bg-muted' : ''}`}
      >
        <Face def={cur} iconClass="size-3" />
        <ChevronDown className="size-2.5 text-muted-foreground" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full z-50 mt-2 w-60 rounded-lg border border-border bg-background p-2 shadow-lg"
        >
          <div className="mx-1 mb-1.5 text-[11px] text-muted-foreground">{t('bubble.typeGroups.text')}</div>
          <div className="grid grid-cols-5 gap-1">{BLOCK_TYPES.filter(d => d.row === 'text').map(tile)}</div>
          <div className="mx-1 mb-1.5 mt-2.5 text-[11px] text-muted-foreground">{t('bubble.typeGroups.block')}</div>
          <div className="grid grid-cols-5 gap-1">{BLOCK_TYPES.filter(d => d.row === 'block').map(tile)}</div>
        </div>
      )}
    </div>
  );
}
