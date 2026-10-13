/** `[[` 补全保留编辑器焦点：一层平铺列表，分组只是标题，上下键跨组移动。 */
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { Extension } from '@tiptap/react';
import { useTranslation } from 'react-i18next';
import Suggestion, { exitSuggestion } from '@tiptap/suggestion';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { DropdownMenu, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { referenceAttrs, referenceGroups, type ReferenceItem, type ReferenceLibrary, type ReferenceTarget } from './wikiLinkCandidates';

export { matchPages } from './wikiLinkCandidates';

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

export function ReferenceSuggestionList({ items, query, active, onActive, onPick, anchor }: {
  /** 已平铺的候选，同组相邻；组首出一次分组标题 */
  items: ReferenceItem[];
  query: string;
  anchor: HTMLElement | null;
  active: number;
  onActive: (index: number) => void;
  onPick: (reference: ReferenceTarget) => void;
}) {
  const { t } = useTranslation('editor');
  return (
    <DropdownMenu open modal={false} highlightItemOnHover={false}>
      <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner anchor={anchor} align="start" sideOffset={4} className="z-50">
      {/* 列表由 TipTap 管理方向键与焦点，避免菜单打开时抢走正文的输入焦点。 */}
      <div role="menu" aria-label={t('wikiLink.menuLabel')} data-reference-suggestion="" onMouseDown={event => event.preventDefault()}
        className="flex w-[360px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
        <div className="max-h-[min(360px,60vh)] overflow-y-auto p-1">
          {!items.length && <p className="px-2 py-2 text-[11px] text-muted-foreground">{t('wikiLink.noMatch')}</p>}
          {items.map((item, i) => {
            const groupStart = i === 0 || items[i - 1].group !== item.group;
            return <div key={`${item.group}:${item.target}`}>
              {groupStart && i > 0 && <DropdownMenuSeparator />}
              {groupStart && <div className="px-2 py-1 text-[11px] text-muted-foreground">{item.group}</div>}
              <button type="button" role="menuitem" data-reference-active={active === i || undefined}
                title={item.title}
                onMouseEnter={() => onActive(i)}
                onMouseDown={event => { event.preventDefault(); onPick(item); }}
                className={`flex h-8 w-full items-center gap-3 rounded-md px-2 text-left ${i === active ? 'bg-accent' : 'hover:bg-accent'}`}>
                <span className="min-w-0 flex-1 truncate text-[13px]"><HighlightedText text={item.title} query={query} /></span>
                <span className="max-w-[50%] shrink-0 truncate text-right text-[11px] text-muted-foreground">{item.detail}</span>
              </button>
            </div>;
          })}
        </div>
        <div className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">{t('wikiLink.hint')}</div>
      </div>
      </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </DropdownMenu>
  );
}

export function createWikiLinkSuggestion(
  getLibrary: () => ReferenceLibrary,
  onActiveChange: (active: boolean) => void = () => {},
  getCurrentRel: () => string | undefined = () => undefined,
  getTopicRel: () => string | undefined = () => undefined,
) {
  return Extension.create({
    name: 'wikiLinkSuggestion',
    addProseMirrorPlugins() {
      let container: HTMLDivElement | null = null;
      let root: Root | null = null;
      let items: ReferenceItem[] = [];
      let query = '';
      let active = 0;
      let pick: (reference: ReferenceTarget) => void = () => {};
      const draw = () => {
        root?.render(<ReferenceSuggestionList anchor={container} items={items} query={query} active={active}
          onActive={index => { active = index; draw(); }} onPick={pick} />);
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
        if (!container?.contains(target) && !target.closest('[data-reference-suggestion]')) dismiss();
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
      return [Suggestion<ReferenceItem, ReferenceTarget>({
        editor: this.editor, char: '[[', allowSpaces: true, allowedPrefixes: null,
        items: ({ query }) => {
          const { books, index } = getLibrary();
          return referenceGroups({ index, books, currentRel: getCurrentRel(), topicRel: getTopicRel(), query })
            .flatMap(group => group.items);
        },
        command: ({ editor, range, props }) => {
          editor.chain().focus().insertContentAt(range, { type: 'wikiLink', attrs: referenceAttrs(props) }).run();
        },
        render: () => ({
          onStart: props => {
            items = props.items; query = props.query; active = 0;
            pick = reference => props.command(reference);
            container = document.createElement('div');
            container.style.position = 'fixed'; container.style.zIndex = '50';
            document.body.appendChild(container);
            root = createRoot(container);
            document.addEventListener('pointerdown', outside);
            onActiveChange(true); draw(); place(props.clientRect?.());
          },
          onUpdate: props => {
            items = props.items; query = props.query; active = 0;
            pick = reference => props.command(reference);
            draw(); place(props.clientRect?.());
          },
          onKeyDown: ({ event }) => {
            if (event.key === 'Escape') { dismiss(); return true; }
            if (!items.length) return false;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              active = (active + delta + items.length) % items.length;
              draw();
              queueMicrotask(() => document.querySelector('[data-reference-active="true"]')?.scrollIntoView?.({ block: 'nearest' }));
              return true;
            }
            if (event.key === 'Enter') { pick(items[active]); return true; }
            return false;
          },
          onExit: close,
        }),
      })];
    },
  });
}
