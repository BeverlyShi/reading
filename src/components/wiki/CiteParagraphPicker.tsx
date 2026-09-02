/**
 * CiteParagraphPicker — 引用段落的两步搜索器（段落引用 · 场景 2e）
 *
 * 主入口仍是「从源页面复制、粘到输出页」；这只搜索器是给「手上没有原文、想去翻」兜底的：
 * 先选页面（候选与 `[[` 补全同一口径，见 matchPages），再选段落，确认后由调用方落地——
 * 斜杠菜单落成引用块，气泡菜单落成句尾出处角标，两个入口共用这一只弹层。
 *
 * 段落列表现读源页面算（listCitableBlocks），只列顶层的段落与标题：列表项、表格、代码块
 * 挂不住块 id，列出来只会让用户挑到一个引不成的东西。「第 N 段」与引用块底部那行同一套编号。
 * 块 id 怎么拿到、怎么安全地进磁盘，全在 citeSource 里（源页面正开着编辑时不许直接写盘）。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, Loader2, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { listCitableBlocks, type CitableBlock } from '@/services/wiki/blockIds';
import { pageTitleFromRel } from '@/services/wiki/refClipboard';
import { readFile } from '@/services/wiki/wikiService';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { ensureSourceBlockId, type CiteTarget } from './citeSource';
import { forgetPageMarkdown } from './wikiEditorExtensions';
import { matchPages } from './wikiLinkSuggestion';
import { TYPE_META, typeDotClass } from './wikiVisuals';

/** 落地成哪一种：引用块（斜杠菜单）还是句尾出处角标（气泡菜单的「补出处」） */
export type CiteMode = 'block' | 'inline';

const CONFIRM_LABEL: Record<CiteMode, string> = { block: '插入引用块', inline: '补出处' };

/** 步骤一右侧那个「N 段」现读源页面算，同一页只读一次（弹层关掉就作废） */
type CountMap = Map<string, number>;

export function CiteParagraphPicker({ pages, currentRel, mode, onCancel, onPick }: {
  /** 全部候选页（含输出页：输出页也能引用输出页） */
  pages: WikiPage[];
  /** 当前正在写的这一页：自己不做自己的出处 */
  currentRel: string;
  mode: CiteMode;
  onCancel: () => void;
  /** 拿到出处了：调用方按 mode 各落各的形态 */
  onPick: (target: CiteTarget) => void;
}) {
  const root = useWikiStore(s => s.root);
  const { updatePageSoon } = useWikiIndex();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<WikiPage | null>(null);
  const [blocks, setBlocks] = useState<CitableBlock[] | null>(null);
  const [picked, setPicked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [counts, setCounts] = useState<CountMap>(() => new Map());
  const countsRef = useRef(counts);
  countsRef.current = counts;

  const candidates = useMemo(
    () => matchPages(pages.filter(p => p.rel !== currentRel), query),
    [pages, currentRel, query],
  );

  // 候选的段落数：列出来的这几页才读，读过的记着不重读
  useEffect(() => {
    if (!root) return;
    let alive = true;
    const missing = candidates.filter(p => !countsRef.current.has(p.rel));
    if (missing.length === 0) return;
    void Promise.all(missing.map(async p => {
      const text = await readFile(root, p.rel).catch(() => null);
      return [p.rel, text === null ? -1 : listCitableBlocks(text).length] as const;
    })).then(pairs => {
      if (!alive) return;
      setCounts(prev => {
        const next = new Map(prev);
        for (const [rel, n] of pairs) next.set(rel, n);
        return next;
      });
    });
    return () => { alive = false; };
  }, [root, candidates]);

  const openPage = (target: WikiPage) => {
    if (!root) return;
    setPage(target);
    setBlocks(null);
    setPicked(0);
    readFile(root, target.rel)
      .then(text => { setBlocks(listCitableBlocks(text)); })
      .catch(() => { setBlocks([]); });
  };

  const back = () => { setPage(null); setBlocks(null); };

  const confirm = async () => {
    if (!root || !page || !blocks || blocks.length === 0 || busy) return;
    const block = blocks[picked];
    if (!block) return;
    setBusy(true);
    try {
      const got = await ensureSourceBlockId(root, page.rel, block);
      if (!got.ok) {
        toast.error('源页面刚被改过，请重新挑一次段落');
        return;
      }
      // 刚打的 id 得让别处看见：索引跟上，引用块底部那行「第 N 段」也别读到缓存里的旧正文
      if (got.wrote) {
        forgetPageMarkdown(page.rel);
        updatePageSoon(page.rel);
      }
      onPick({ rel: page.rel, title: pageTitleFromRel(page.rel), blockId: got.blockId, text: block.text });
    } catch {
      toast.error('写入源页面失败');
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      // 不让 Esc 漏到 window 上：那一层会顺手关掉最右侧的预览栏（见 usePeekColumns）
      e.stopPropagation();
      if (page) back();
      else onCancel();
      return;
    }
    const list = page ? (blocks ?? []) : candidates;
    if (list.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setPicked(i => (i + 1) % list.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setPicked(i => (i - 1 + list.length) % list.length); }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (page) void confirm();
      else openPage(candidates[picked] ?? candidates[0]);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center" onKeyDown={onKeyDown}>
      {/* 点弹层外面就是取消：与斜杠菜单一样，不做遮罩色，正文照旧看得见 */}
      <div className="absolute inset-0" onMouseDown={onCancel} />
      <div
        role="dialog"
        aria-label="引用段落"
        className="relative mt-[14vh] w-[520px] max-w-[calc(100vw-32px)] rounded-lg border border-border bg-background px-3.5 py-3 shadow-lg"
      >
        {page ? (
          <>
            <div className="mb-2.5 flex items-center gap-1.5">
              <button
                type="button"
                title="返回选页面"
                aria-label="返回选页面"
                onClick={back}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className={typeDotClass(page.type)} />
              <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{page.title}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {blocks ? `${blocks.length} 段` : '读取中…'}
              </span>
            </div>
            <ParagraphList blocks={blocks} picked={picked} onPick={setPicked} />
            <div className="mt-3 flex items-center gap-2.5 border-t border-border pt-2.5">
              <button
                type="button"
                disabled={busy || !blocks || blocks.length === 0}
                onClick={() => void confirm()}
                className="flex h-7 items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                {CONFIRM_LABEL[mode]}
              </button>
              <span className="text-[11px] text-muted-foreground">出处自动写好，无需再填</span>
            </div>
          </>
        ) : (
          <>
            <div className="mb-2.5 flex items-center gap-2">
              <span className="flex-1 text-[13px] font-semibold">引用段落</span>
              <button
                type="button"
                title="关闭"
                aria-label="关闭"
                onClick={onCancel}
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            <label className="flex h-[30px] items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5">
              <Search className="h-3 w-3 shrink-0 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                spellCheck={false}
                placeholder="搜页面名"
                aria-label="搜页面名"
                onChange={e => { setQuery(e.target.value); setPicked(0); }}
                className="min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              />
            </label>
            <div className="mt-2.5 flex max-h-[260px] flex-col gap-0.5 overflow-y-auto">
              {candidates.length === 0 ? (
                <div className="px-1 py-2 text-[12px] text-muted-foreground">没有匹配的页面</div>
              ) : candidates.map((p, i) => {
                const n = counts.get(p.rel);
                return (
                  <button
                    key={p.rel}
                    type="button"
                    title={p.rel}
                    onMouseDown={e => { e.preventDefault(); openPage(p); }}
                    className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
                      i === picked ? 'bg-muted text-foreground' : 'text-foreground/80 hover:bg-muted/60'
                    }`}
                  >
                    <span className={typeDotClass(p.type)} />
                    <span className="min-w-0 flex-1 truncate">{p.title}</span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {TYPE_META[p.type].label}
                      {n !== undefined && n >= 0 ? ` · ${n} 段` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ParagraphList({ blocks, picked, onPick }: {
  blocks: CitableBlock[] | null;
  picked: number;
  onPick: (i: number) => void;
}) {
  if (!blocks) return <div className="px-1 py-2 text-[12px] text-muted-foreground">读取中…</div>;
  if (blocks.length === 0) {
    return <div className="px-1 py-2 text-[12px] text-muted-foreground">这一页没有能引用的段落</div>;
  }

  return (
    <div className="flex max-h-[280px] flex-col gap-1 overflow-y-auto">
      {blocks.map((block, i) => (
        <button
          key={block.index}
          type="button"
          onMouseDown={e => { e.preventDefault(); onPick(i); }}
          className={`rounded-lg border px-2.5 py-2 text-left text-[12px] leading-[1.55] transition-colors ${
            i === picked
              ? 'border-primary bg-primary/8 text-foreground'
              : 'border-transparent text-muted-foreground hover:bg-muted/60'
          }`}
        >
          {/* 预览最多三行，长段落截断 */}
          <span className="line-clamp-3">
            <span className={i === picked ? 'text-primary' : 'text-muted-foreground'}>第 {block.index} 段　</span>
            {block.text}
          </span>
        </button>
      ))}
    </div>
  );
}
