/**
 * RecentSection — 工作台首页右栏「最近」（照原型 .design/workbench-home 的 Main 画板）。
 *
 * 记录来自 recentStore（App 导航进入 wiki 页 / 整屏阅读 / 输出文档时记一笔），这里只显示前 8 条。
 * 标题、类型、副标题渲染时从 wiki 索引与书库现取，取不到（已删除）的跳过；不显示时间。
 * 索引还没对上当前根、或书库还没加载完一次时先不出内容，免得把还没读到的条目当成已删除、先闪一下空态。
 *
 * 样式：灰色托盘 `rounded-2xl bg-muted` 里一张白卡 `rounded-lg`，一行 = 28px 类型色块 + 13px 标题 + 11px 副标题。
 * 色块颜色不照原型（原型概念用了青色），统一取 app 的类型色：wiki 页走 TYPE_META.tile，资料走格式色。
 */

import { useMemo, type ReactNode } from 'react';
import { Boxes, FileText, Folder, Lightbulb, Quote, type LucideIcon } from 'lucide-react';
import { useBookStore } from '@/stores/bookStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { readRecent, type RecentEntry } from '@/services/recent/recentStore';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { FORMAT_NAME } from '@/services/library/materialsFilter';
import { outputTopicRels } from '@/services/topics/topicStats';
import type { WikiIndex, WikiPageType } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { STATUS_LABEL, TYPE_META } from '@/components/wiki/wikiVisuals';
import { FormatIcon, formatTileClass } from '@/components/topics/topicVisuals';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';

/** 首页显示几条 */
export const RECENT_SHOWN = 8;

/** wiki 页类型 → 色块图标；配色取 TYPE_META 的类型色（与各屏色点同一套），资料取格式色 */
const PAGE_ICON: Record<WikiPageType, LucideIcon> = {
  question: Folder,
  output: FileText,
  concept: Lightbulb,
  entity: Boxes,
  excerpt: Quote,
};

export interface RecentItem {
  entry: RecentEntry;
  title: string;
  subtitle: string;
  tile: string;
  icon: ReactNode;
}

/**
 * 把记录解析成可显示的行：取不到的跳过，最多 limit 条。
 * 副标题：主题 →「主题 · 状态」；主题页（output）→「主题页 · 所属主题」；资料 →「资料 · 格式（· 未归类）」；其余 → 类型名。
 */
export function resolveRecent(
  entries: RecentEntry[],
  index: WikiIndex,
  books: Book[],
  { indexed, limit = RECENT_SHOWN }: { indexed: boolean; limit?: number },
): RecentItem[] {
  const booksById = new Map(books.map(book => [book.id, book]));
  let bookTopics: Map<string, string[]> | null = null;
  const items: RecentItem[] = [];
  for (const entry of entries) {
    if (items.length >= limit) break;
    if (entry.kind === 'reader') {
      const book = booksById.get(entry.key);
      if (!book) continue;
      bookTopics ??= buildBookTopicIndex(index);
      const unclassified = indexed && !bookTopics.has(book.id);
      items.push({
        entry,
        title: book.title,
        subtitle: [i18n.t('workbench:recent.source'), FORMAT_NAME[book.format] ?? book.format, unclassified && i18n.t('workbench:recent.unclassified')].filter(Boolean).join(' · '),
        tile: formatTileClass(book.format),
        icon: <FormatIcon format={book.format} className="size-3" />,
      });
      continue;
    }
    const page = index.byRel.get(entry.key);
    if (!page) continue;
    const Icon = PAGE_ICON[page.type];
    const { tile } = TYPE_META[page.type];
    let subtitle: string;
    if (page.type === 'question') subtitle = i18n.t('workbench:recent.topicSubtitle', { status: STATUS_LABEL[page.status] });
    else if (page.type === 'output') {
      const topic = outputTopicRels(page, index).map(rel => index.byRel.get(rel)?.title).find(Boolean);
      subtitle = topic ? i18n.t('workbench:recent.outputSubtitle', { topic }) : i18n.t('workbench:recent.output');
    } else subtitle = TYPE_META[page.type].label;
    items.push({ entry, title: page.title, subtitle, tile, icon: <Icon className="size-3" /> });
  }
  return items;
}

export function RecentSection({ onOpen }: {
  /** 点一行回到原处（wiki 页与输出文档都给 rel，资料给 bookId） */
  onOpen: (entry: RecentEntry) => void;
}) {
  const { t } = useTranslation('workbench');
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);

  // 首页每次进来都重挂，挂上时读一次就够（记录都发生在别的屏）
  const entries = useMemo(() => readRecent(root), [root]);
  const indexed = !!root && indexedRoot === root;
  const ready = (!root || indexed) && booksLoaded;
  const items = useMemo(
    () => (ready ? resolveRecent(entries, index, books, { indexed }) : null),
    [ready, entries, index, books, indexed],
  );

  return (
    <section aria-labelledby="workbench-recent-heading" className="flex min-w-0 flex-[2_1_300px] flex-col gap-2.5">
      <div className="flex h-6 items-center">
        <h2 id="workbench-recent-heading" className="text-sm font-semibold">{t('recent.title')}</h2>
      </div>
      {items && (items.length === 0 ? (
        <div className="rounded-2xl bg-muted px-4 py-[18px] text-[11px] leading-relaxed text-muted-foreground">
          {t('recent.empty')}
        </div>
      ) : (
        <div className="rounded-2xl border border-border/70 bg-muted p-1.5">
          <ul className="flex flex-col rounded-lg bg-background p-1">
            {items.map(item => (
              <li key={`${item.entry.kind}:${item.entry.key}`}>
                <button
                  type="button"
                  title={item.title}
                  onClick={() => onOpen(item.entry)}
                  className="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-[7px] text-left outline-hidden hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span aria-hidden="true" className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', item.tile)}>
                    {item.icon}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-xs leading-[1.4]">{item.title}</span>
                    <span className="truncate text-[11px] leading-[1.4] text-muted-foreground">{item.subtitle}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
