/**
 * CiteMenu — 没有选取态时，选区工具栏点「引用」展开的「引用到…」菜单（照原型 CiteFlow / CiteTo）
 *
 * 列本主题的总结（最近改过的在前，第一篇标「最近」），点一篇就把这块引用追加到它末尾；
 * 下面一项「新建总结并引用」在本主题下新建一篇、以这块开头。不在任何主题里（未归类的阅读壳）
 * 就列全库最近的总结、不给新建。落完出 toast，「查看」把那篇开成标签（在主题工作区里才有）。
 * 引用块在点「引用」那一刻就造好了（选区一点菜单就可能没了），这里只管落到哪。
 */

import { useContext, useState } from 'react';
import type { JSONContent } from '@tiptap/react';
import { Plus } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { topicOutputs } from '@/services/topics/topicStats';
import { appendCiteToPage, createSummaryWithCite } from '@/services/wiki/citeTo';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { PeekContext } from './peekContext';
import { useWikiStructure } from '@/hooks/data';

/** 没有主题时最多列几篇全库最近的总结 */
const RECENT_LIMIT = 8;

const ROW = 'flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-foreground outline-hidden hover:bg-muted focus-visible:bg-muted disabled:opacity-50';

export function CiteMenu({ node, topicRel, excludeRel, onDone, className, style }: {
  /** 要落下去的那块引用 */
  node: JSONContent;
  /** 所在主题：列它的总结、给「新建总结并引用」；不给就列全库最近的总结 */
  topicRel?: string;
  /** 这块出自的那一页：不列它自己 */
  excludeRel?: string;
  /** 落完（或失败）后收起菜单 */
  onDone: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  const { t } = useTranslation('editor');
  const index = useWikiStructure();
  const openPeek = useContext(PeekContext);
  const [busy, setBusy] = useState(false);
  const inTopic = !!topicRel && index.byRel.get(topicRel)?.type === 'question';
  const targets = (inTopic
    ? topicOutputs(index, topicRel!)
    : [...index.byType.output].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)).slice(0, RECENT_LIMIT)
  ).filter(page => page.rel !== excludeRel);

  const done = (message: string, rel: string) => {
    toast(message, openPeek ? { action: { label: t('cite.view'), onClick: () => openPeek(rel) } } : undefined);
    onDone();
  };
  const fail = (e: unknown) => {
    toast.error(e instanceof Error && e.message ? e.message : t('cite.failed'));
    onDone();
  };

  const pick = async (rel: string, title: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await appendCiteToPage(rel, node);
      done(t('cite.addedTo', { title: truncateTitle(title, 16) }), rel);
    } catch (e) { fail(e); }
  };
  const pickNew = async () => {
    if (busy || !topicRel) return;
    setBusy(true);
    try {
      const rel = await createSummaryWithCite(topicRel, node);
      const title = useWikiIndexStore.getState().index.byRel.get(rel)?.title ?? t('cite.newSummaryTitle');
      done(t('cite.createdAndCited', { title: truncateTitle(title, 16) }), rel);
    } catch (e) { fail(e); }
  };

  return (
    <div
      role="menu"
      aria-label={t('cite.menuLabel')}
      // 选区在正文里：点菜单不能把它抢走，也不能冒到阅读器根上把工具栏关掉
      onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }}
      className={cn('w-[280px] rounded-lg border border-border bg-background p-1.5 shadow-lg', className)}
      style={style}
    >
      <div className="px-2 pt-1.5 pb-1 text-xs text-muted-foreground">{inTopic ? t('cite.toTopicSummary') : t('cite.toSummary')}</div>
      {targets.map((page, i) => (
        <button key={page.rel} type="button" role="menuitem" disabled={busy} className={ROW} onClick={() => void pick(page.rel, page.title)}>
          <span aria-hidden="true" className="size-2 shrink-0 rounded-[2px] bg-foreground/70" />
          <span className="min-w-0 flex-1 truncate">{page.title}</span>
          {i === 0 && <span className="shrink-0 text-xs text-fg-4">{t('cite.recent')}</span>}
        </button>
      ))}
      {targets.length === 0 && !inTopic && (
        <div className="px-2 py-2 text-xs text-fg-4">{t('cite.noSummaries')}</div>
      )}
      {inTopic && (
        <>
          {targets.length > 0 && <div className="mx-0.5 my-1.5 h-px bg-border" />}
          <button type="button" role="menuitem" disabled={busy} className={ROW} onClick={() => void pickNew()}>
            <Plus aria-hidden="true" className="size-3 shrink-0" />
            <span>{t('cite.newSummaryAndCite')}</span>
          </button>
        </>
      )}
    </div>
  );
}
