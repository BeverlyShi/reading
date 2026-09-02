/**
 * wikiLinkSuggestion — 输入 `[[` 弹页面补全（wiki 编辑器 · 批 2b）
 *
 * 补全数据就是现成的 wiki 索引，不另建一套。选中后直接插入 wikiLink 节点——
 * 不是插一段 `[[名]]` 文本再等重新解析，省掉一次「文本态/节点态」不一致的窗口。
 *
 * 页面列表通过 getPages 现取（而不是配置时定死）：索引会随后台重建刷新，
 * 编辑器却是挂载一次用到底的，定死就会补全到过期的页面名。
 */

import { createRoot, type Root } from 'react-dom/client';
import { Extension } from '@tiptap/react';
import Suggestion, { type SuggestionProps } from '@tiptap/suggestion';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { TYPE_META, typeDotClass } from './wikiVisuals';

/** 最多列几条：再多就该去搜索页找了，补全不是浏览器 */
const MAX_ITEMS = 8;

/** 候选匹配与排序（导出供测试钉住排序口径） */
export function matchPages(pages: WikiPage[], query: string): WikiPage[] {
  const q = query.trim().toLowerCase();
  const hit = q
    ? pages.filter(p => p.title.toLowerCase().includes(q))
    : pages;
  // 空查询时给最近改过的；有查询时前缀命中的排前面
  const scored = hit.slice().sort((a, b) => {
    if (q) {
      const pa = a.title.toLowerCase().startsWith(q) ? 0 : 1;
      const pb = b.title.toLowerCase().startsWith(q) ? 0 : 1;
      if (pa !== pb) return pa - pb;
    }
    return (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0);
  });
  return scored.slice(0, MAX_ITEMS);
}

function SuggestionList({ items, active, onPick }: {
  items: WikiPage[];
  active: number;
  onPick: (page: WikiPage) => void;
}) {
  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-background shadow-lg px-3 py-2 text-[12px] text-muted-foreground">
        没有匹配的页面
      </div>
    );
  }

  return (
    <div className="min-w-[220px] max-w-[320px] overflow-hidden rounded-lg border border-border bg-background py-1 shadow-lg">
      {items.map((page, i) => (
        <button
          key={page.rel}
          type="button"
          title={page.rel}
          // mousedown 会先把编辑器的选区抢走，用它来选中才不会丢插入位置
          onMouseDown={e => { e.preventDefault(); onPick(page); }}
          className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] transition-colors ${
            i === active ? 'bg-muted text-foreground' : 'text-foreground/80 hover:bg-muted/60'
          }`}
        >
          <span className={typeDotClass(page.type)} />
          <span className="min-w-0 flex-1 truncate">{page.title}</span>
          <span className="shrink-0 text-[11px] text-muted-foreground">{TYPE_META[page.type].label}</span>
        </button>
      ))}
    </div>
  );
}

export function createWikiLinkSuggestion(
  getPages: () => WikiPage[],
  /** 菜单开/关：外层据此暂缓自动保存，免得半截的 `[[` 进 git */
  onActiveChange: (active: boolean) => void = () => {},
) {
  return Extension.create({
    name: 'wikiLinkSuggestion',

    addProseMirrorPlugins() {
      let container: HTMLDivElement | null = null;
      let root: Root | null = null;
      let items: WikiPage[] = [];
      let active = 0;
      let pick: (page: WikiPage) => void = () => {};

      const place = (rect: DOMRect | null | undefined) => {
        if (!container || !rect) return;
        container.style.left = `${rect.left}px`;
        container.style.top = `${rect.bottom + 4}px`;
      };

      const draw = () => {
        root?.render(<SuggestionList items={items} active={active} onPick={p => pick(p)} />);
      };

      const close = () => {
        root?.unmount();
        container?.remove();
        root = null;
        container = null;
        onActiveChange(false);
      };

      return [
        Suggestion<WikiPage, WikiPage>({
          editor: this.editor,
          char: '[[',
          // 页面名里有空格是常态，不能一遇空格就收
          allowSpaces: true,
          // 中文正文没有词间空格，而默认前缀规则（只放行空格与块首）会把句中的 `[[` 全挡掉，
          // 这个入口在中文写作里等于废的。关掉前缀限制：句子中间打 `[[` 也能唤起补全。
          allowedPrefixes: null,
          items: ({ query }) => matchPages(getPages(), query),

          // 直接落成 wikiLink 节点：raw 是磁盘上真正写下去的那串字符
          command: ({ editor, range, props: page }) => {
            editor
              .chain()
              .focus()
              .insertContentAt(range, {
                type: 'wikiLink',
                attrs: { raw: `[[${page.title}]]`, target: page.title, alias: null },
              })
              .run();
          },

          render: () => ({
            onStart: props => {
              items = props.items;
              active = 0;
              pick = page => props.command(page);
              container = document.createElement('div');
              container.style.position = 'fixed';
              container.style.zIndex = '50';
              document.body.appendChild(container);
              root = createRoot(container);
              onActiveChange(true);
              draw();
              place(props.clientRect?.());
            },

            onUpdate: (props: SuggestionProps<WikiPage, WikiPage>) => {
              items = props.items;
              // 列表变了就把高亮收回第一条，免得指向一条已经不在列表里的
              active = 0;
              pick = page => props.command(page);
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
