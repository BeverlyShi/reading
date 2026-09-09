/** `[[` 补全保留编辑器焦点；书籍的第二级复用 shadcn 子菜单。 */
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { Extension } from '@tiptap/react';
import Suggestion, { exitSuggestion } from '@tiptap/suggestion';
import { BookOpen } from 'lucide-react';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import {
  DropdownMenu, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { TYPE_META, typeDotClass } from './wikiVisuals';
import { referenceAttrs, referenceCandidates, type ReferenceCandidate, type ReferenceLibrary, type ReferenceTarget } from './wikiLinkCandidates';

export { matchPages } from './wikiLinkCandidates';

const entryGroupLabel: Record<string, string> = {
  '来源笔记': '来源页',
  '概念': '概念页',
  '实体': '实体页',
};

function HighlightedText({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let at = lower.indexOf(needle, cursor);
  while (at !== -1) {
    if (at > cursor) parts.push(text.slice(cursor, at));
    parts.push(<mark key={at} className="rounded-sm bg-primary/15 px-0.5 text-inherit">{text.slice(at, at + q.length)}</mark>);
    cursor = at + q.length;
    at = lower.indexOf(needle, cursor);
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

export function ReferenceSuggestionList({ items, query, active, opened, childActive, onActive, onOpen, onPick, anchor }: {
  items: ReferenceCandidate[];
  query: string;
  anchor: HTMLElement | null;
  active: number;
  opened: number | null;
  childActive: number | null;
  onActive: (index: number) => void;
  onOpen: (index: number | null) => void;
  onPick: (reference: ReferenceTarget) => void;
}) {
  return (
    <DropdownMenu open modal={false} highlightItemOnHover={false}>
      <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner anchor={anchor} align="start" sideOffset={4} className="z-50">
      {/* 根列表由 TipTap 管理方向键与焦点，避免菜单打开时抢走正文的输入焦点。 */}
      <div role="menu" aria-label="插入引用" data-reference-suggestion="" onMouseDown={event => event.preventDefault()}
        className="max-h-[min(360px,60vh)] w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg">
        {!items.length && <p className="px-2 py-2 text-xs text-muted-foreground">没有匹配的主题或资料</p>}
        {items.map((item, i) => {
          const group = item.kind !== 'page' || item.page.type !== 'question' ? '资料库' : '主题';
          const previous = items[i - 1];
          const previousGroup = previous && (previous.kind !== 'page' || previous.page.type !== 'question') ? '资料库' : '主题';
          const key = item.kind === 'book' ? `book:${item.book.id}` : item.page.rel;
          return <div key={key}>
            {i > 0 && group !== previousGroup && <DropdownMenuSeparator />}
            {(i === 0 || group !== previousGroup) && <div className="px-2 py-1 text-xs text-muted-foreground">{group}</div>}
            {item.kind === 'page' ? <button type="button" role="menuitem" data-reference-active={active === i || undefined}
              title={item.page.rel}
              onMouseEnter={() => { onActive(i); onOpen(null); }}
              onMouseDown={event => { event.preventDefault(); onPick(item.reference); }}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] ${i === active ? 'bg-accent' : 'hover:bg-accent'}`}>
              <span className={typeDotClass(item.page.type)} />
              <span className="min-w-0 flex-1 truncate"><HighlightedText text={item.page.title} query={query} /></span>
              <span className="max-w-[45%] shrink-0 truncate text-right text-[11px] text-muted-foreground">
                {TYPE_META[item.page.type].label}
              </span>
            </button> : <DropdownMenuSub open={opened === i} highlightItemOnHover={false}
              onOpenChange={value => { if (value) { onActive(i); onOpen(i); } else if (opened === i) onOpen(null); }}>
              <DropdownMenuSubTrigger data-reference-active={active === i || undefined} title={item.book.title} className={`w-full px-2 py-1.5 text-[13px] ${i === active ? 'bg-accent' : ''}`}
                onMouseEnter={event => { event.preventBaseUIHandler(); onActive(i); onOpen(i); }}
                onClick={event => { event.preventDefault(); event.preventBaseUIHandler(); }}
                onMouseDown={event => { event.preventDefault(); event.preventBaseUIHandler(); onActive(i); onOpen(i); }}>
                <BookOpen /><span className="min-w-0 flex-1 truncate text-left"><HighlightedText text={item.book.title} query={query} /></span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent finalFocus={false} className="max-h-[min(360px,60vh)] w-72 max-w-[calc(100vw-16px)] overflow-y-auto"
                onMouseDown={event => event.preventDefault()}>
                {[...new Set(item.entries.map(entry => entry.group))].map(label => <DropdownMenuGroup key={label}>
                  <DropdownMenuLabel>{entryGroupLabel[label] ?? label}</DropdownMenuLabel>
                  {item.entries.map((entry, j) => entry.group === label && <DropdownMenuItem key={entry.target}
                    title={entry.target} className={childActive === j ? 'bg-accent' : 'hover:bg-accent'}
                    onMouseDown={event => { event.preventDefault(); onPick(entry); }}>
                    {entry.type === 'book' ? <BookOpen /> : <span className={typeDotClass(entry.type)} />}
                    <span className="truncate"><HighlightedText text={entry.title} query={query} /></span>
                  </DropdownMenuItem>)}
                </DropdownMenuGroup>)}
              </DropdownMenuSubContent>
            </DropdownMenuSub>}
          </div>;
        })}
      </div>
      </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </DropdownMenu>
  );
}

export function createWikiLinkSuggestion(
  getPages: () => WikiPage[],
  onActiveChange: (active: boolean) => void = () => {},
  getLibrary: () => ReferenceLibrary | undefined = () => undefined,
  getCurrentRel: () => string | undefined = () => undefined,
) {
  return Extension.create({
    name: 'wikiLinkSuggestion',
    addProseMirrorPlugins() {
      let container: HTMLDivElement | null = null;
      let root: Root | null = null;
      let items: ReferenceCandidate[] = [];
      let query = '';
      let active = 0;
      let opened: number | null = null;
      let childActive: number | null = null;
      let pick: (reference: ReferenceTarget) => void = () => {};
      const draw = () => {
        root?.render(<ReferenceSuggestionList anchor={container} items={items} query={query} active={active} opened={opened} childActive={childActive}
          onActive={index => { active = index; draw(); }}
          onOpen={index => { opened = index; childActive = null; draw(); }} onPick={pick} />);
      };
      const place = (rect: DOMRect | null | undefined) => {
        if (!container || !rect) return;
        container.style.left = `${rect.left}px`;
        container.style.top = `${rect.top}px`;
        container.style.width = `${rect.width}px`;
        container.style.height = `${rect.height}px`;
      };
      const dismiss = () => exitSuggestion(this.editor.view);
      const outside = (event: PointerEvent) => {
        const target = event.target as HTMLElement;
        if (!container?.contains(target) && !target.closest('[data-reference-suggestion], [data-slot="dropdown-menu-sub-content"]')) dismiss();
      };
      const close = () => {
        document.removeEventListener('pointerdown', outside);
        const previousRoot = root;
        root = null;
        // ProseMirror 可能在 React 事件/提交中退出补全，延后卸载独立 root。
        queueMicrotask(() => previousRoot?.unmount());
        container?.remove();
        container = null;
        onActiveChange(false);
      };
      return [Suggestion<ReferenceCandidate, ReferenceTarget>({
        editor: this.editor, char: '[[', allowSpaces: true, allowedPrefixes: null,
        items: ({ query }) => referenceCandidates(getPages(), query, getLibrary(), getCurrentRel()),
        command: ({ editor, range, props }) => {
          editor.chain().focus().insertContentAt(range, { type: 'wikiLink', attrs: referenceAttrs(props) }).run();
        },
        render: () => ({
          onStart: props => {
            items = props.items; query = props.query; active = 0; opened = null; childActive = null;
            pick = reference => props.command(reference);
            container = document.createElement('div');
            container.style.position = 'fixed'; container.style.zIndex = '50';
            document.body.appendChild(container);
            root = createRoot(container);
            document.addEventListener('pointerdown', outside);
            onActiveChange(true); draw(); place(props.clientRect?.());
          },
          onUpdate: props => {
            items = props.items; query = props.query; active = 0; opened = null; childActive = null;
            pick = reference => props.command(reference);
            draw(); place(props.clientRect?.());
          },
          onKeyDown: ({ event }) => {
            if (event.key === 'Escape') {
              if (opened !== null) { opened = null; childActive = null; draw(); } else dismiss();
              return true;
            }
            if (!items.length) return false;
            const item = items[active];
            if (event.key === 'ArrowLeft' && opened !== null) { opened = null; childActive = null; draw(); return true; }
            if (event.key === 'ArrowRight' && item.kind === 'book') { opened = active; childActive = 0; draw(); return true; }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              if (opened === active && item.kind === 'book') childActive = ((childActive ?? (delta === 1 ? -1 : 0)) + delta + item.entries.length) % item.entries.length;
              else { active = (active + delta + items.length) % items.length; opened = null; childActive = null; }
              draw();
              queueMicrotask(() => document.querySelector(opened !== null ? '[data-slot="dropdown-menu-sub-content"] .bg-accent' : '[data-reference-active="true"]')?.scrollIntoView({ block: 'nearest' }));
              return true;
            }
            if (event.key === 'Enter') {
              if (item.kind === 'page') pick(item.reference);
              else if (opened === active && childActive !== null) pick(item.entries[childActive]);
              else { opened = active; childActive = 0; draw(); }
              return true;
            }
            return false;
          },
          onExit: close,
        }),
      })];
    },
  });
}
