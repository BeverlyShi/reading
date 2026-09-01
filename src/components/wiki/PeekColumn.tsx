/**
 * PeekColumn — 主栏右侧的只读预览栏（局部关系图 · 多栏并置）
 *
 * 点关系图节点开出来的那一栏：正文照读，但不给编辑——要改就点栏头的「在本页打开」走正式跳转，
 * 那是这一栏唯一的编辑出口。正文每次挂载重读一次磁盘（不缓存），保证看到的是最新的那一版。
 */

import { useEffect, useState } from 'react';
import { ExternalLink, Pin, X } from 'lucide-react';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { formatMonthDayFromMs, type WikiNameIndex } from '@/services/wiki/pageView';
import { readFile } from '@/services/wiki/wikiService';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { useWikiStore } from '@/stores/wikiStore';
import { cn } from '@/lib/utils';
import { WikiMarkdown } from './WikiMarkdown';
import { PEEK_W } from './usePeekColumns';
import { TYPE_META } from './wikiVisuals';

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ready'; body: string };

export function PeekColumn({ rel, page, names, pinned, onClose, onTogglePin, onOpenPage, onOpenPeek }: {
  rel: string;
  /** 不在索引里（悬空）时为 undefined */
  page: WikiPage | undefined;
  names: WikiNameIndex;
  pinned: boolean;
  onClose: () => void;
  onTogglePin: () => void;
  /** 在本页打开：只读栏不能编辑，这是唯一的编辑出口 */
  onOpenPage: () => void;
  /** 预览栏正文里的 wiki 链接同样开新栏，不跳转 */
  onOpenPeek: (rel: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const [load, setLoad] = useState<Load>({ state: 'loading' });

  useEffect(() => {
    let alive = true;
    if (!root || !page) { setLoad({ state: 'loading' }); return; }
    setLoad({ state: 'loading' });
    readFile(root, rel)
      .then(text => { if (alive) setLoad({ state: 'ready', body: splitFrontmatter(text).body }); })
      .catch(() => { if (alive) setLoad({ state: 'error' }); });
    return () => { alive = false; };
  }, [root, rel, page]);

  const type = page ? TYPE_META[page.type] : null;
  const updated = page ? formatMonthDayFromMs(page.mtimeMs) : null;

  return (
    <section
      data-peek={rel}
      style={{ width: PEEK_W }}
      className={cn(
        'shrink-0 h-full flex flex-col rounded-xl border bg-card overflow-hidden',
        pinned ? 'border-primary shadow-sm' : 'border-border',
      )}
    >
      <div className="h-[38px] shrink-0 flex items-center gap-2 px-3 border-b border-border">
        {type && <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', type.dot)} />}
        <span className="flex-1 min-w-0 truncate text-[13px] font-semibold" title={rel}>
          {page?.title ?? rel}
        </span>
        <HeadButton label="在本页打开" onClick={onOpenPage}>
          <ExternalLink className="h-3.5 w-3.5" />
        </HeadButton>
        <HeadButton label={pinned ? '取消固定' : '固定'} active={pinned} onClick={onTogglePin}>
          <Pin className="h-3.5 w-3.5" />
        </HeadButton>
        <HeadButton label="关闭" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </HeadButton>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-3.5 pb-5">
        {!page ? (
          <div className="text-[12px] text-muted-foreground">库中没有这个页面</div>
        ) : (
          <>
            <div className="text-[12px] text-muted-foreground">
              {type?.label} · 只读{updated ? ` · ${updated}更新` : ''}
            </div>
            <div className="mt-3">
              {load.state === 'loading' && <div className="text-[12px] text-muted-foreground">加载中…</div>}
              {load.state === 'error' && <div className="text-[12px] text-danger">读取失败</div>}
              {load.state === 'ready' && (
                <WikiMarkdown
                  body={load.body}
                  names={names}
                  fromType={page.type}
                  rel={rel}
                  onOpenPage={onOpenPeek}
                />
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function HeadButton({ label, active, onClick, children }: {
  label: string;
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'w-[22px] h-[22px] shrink-0 flex items-center justify-center rounded-md transition-colors',
        active ? 'text-primary hover:bg-muted' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
