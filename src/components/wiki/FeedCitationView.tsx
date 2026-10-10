/**
 * FeedCitationView — 订阅条目出处角标（信息速递 · 批 2，PRD §3.4）。
 *
 * 正文里是一个上标序号（本篇第几个订阅角标，按文档顺序现算）。悬停 300ms 出浮层：
 * 源名 · 时间 / 条目标题 / 摘要两行；点角标或点浮层都在「订阅 › 动态」的标签栏里开这条原文（openFeedItemTab），
 * ⌘ 点后台开。开了就收起浮层；角标所在的标签被藏起来时（刚切到原文标签）浮层不许再弹，
 * 否则它没有锚点可贴，会飘到窗口左上角。读速递、悬停都不改已看状态，打开原文才算看过。条目已删除（ignored）或查不到：
 * 角标置灰、浮层说「这条已删除」、不可点。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { feedItemIdFromTarget, lookupFeedItem } from '@/services/digest/feedReference';
import { formatListTime } from '@/services/feed/formatTime';
import type { FeedItem } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { openFeedItemTab, useFeedTabRequestStore } from '@/stores/feedTabRequestStore';

const SELECTED_RING = 'ring-2 ring-primary/40 rounded';

/** 本篇里第几个订阅角标 */
function useFeedCitationSeq(props: NodeViewProps): number {
  const { editor, getPos } = props;
  const posRef = useRef(getPos);
  posRef.current = getPos;
  const [seq, setSeq] = useState(1);

  useEffect(() => {
    const update = () => {
      const self = posRef.current?.();
      if (self == null) return;
      let n = 0;
      let mine = 0;
      editor.state.doc.descendants((child, at) => {
        if (child.type.name !== 'wikiLink' || child.attrs.alias != null) return true;
        if (!feedItemIdFromTarget(String(child.attrs.target ?? ''))) return false;
        n += 1;
        if (at === self) mine = n;
        return false;
      });
      if (mine > 0) setSeq(mine);
    };
    update();
    editor.on('update', update);
    return () => { editor.off('update', update); };
  }, [editor]);

  return seq;
}

type Lookup = { kind: 'loading' } | { kind: 'item'; item: FeedItem } | { kind: 'gone' };

export function FeedCitationView(props: NodeViewProps) {
  const { node, selected } = props;
  const itemId = feedItemIdFromTarget(String(node.attrs.target ?? ''))!;
  const seq = useFeedCitationSeq(props);
  const loaded = useInboxStore(s => s.items);
  const feeds = useInboxStore(s => s.feeds);
  const [open, setOpenRaw] = useState(false);
  // 触发器实际渲染成 <sup>，类型上按按钮声明只为过 PopoverTrigger 的 ref 签名；只用到 getClientRects
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** 只在角标看得见时才开：标签被 hidden 藏起来后 getClientRects 为空 */
  const setOpen = useCallback((next: boolean) => {
    if (next && !triggerRef.current?.getClientRects().length) return;
    setOpenRaw(next);
  }, []);
  // 任何一处开了原文标签（角标所在的速递随即被藏起来），开着的浮层都收掉
  const tabRequest = useFeedTabRequestStore(s => s.request);
  useEffect(() => { if (tabRequest) setOpenRaw(false); }, [tabRequest]);
  const [state, setState] = useState<Lookup>(() => {
    const hit = loaded.find(item => item.id === itemId);
    return hit ? { kind: 'item', item: hit } : { kind: 'loading' };
  });

  // 状态跟着 store 走（在别处删了 / 看了）；store 里没有的，悬停时才去库里查
  useEffect(() => {
    const hit = loaded.find(item => item.id === itemId);
    if (hit) { setState({ kind: 'item', item: hit }); return; }
    if (!open && state.kind !== 'loading') return;
    let alive = true;
    void lookupFeedItem(itemId, loaded).then(item => {
      if (alive) setState(item ? { kind: 'item', item } : { kind: 'gone' });
    });
    return () => { alive = false; };
    // state.kind 只用来判断要不要查，不进依赖：查完它变了不该再查一遍
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId, loaded, open]);

  const item = state.kind === 'item' ? state.item : null;
  const gone = state.kind === 'gone' || item?.status === 'ignored';
  const feed = item ? feeds.find(f => f.id === item.feedId) : undefined;
  const when = item ? formatListTime(item.publishedAt ?? item.fetchedAt) : '';
  const openItem = (e: React.MouseEvent) => {
    e.preventDefault();
    if (gone) return;
    setOpenRaw(false);
    openFeedItemTab(itemId, { background: e.metaKey || e.ctrlKey });
  };

  return (
    <NodeViewWrapper as="span" className={`inline ${selected ? SELECTED_RING : ''}`}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          nativeButton={false}
          openOnHover
          delay={300}
          ref={triggerRef}
          render={<sup />}
          contentEditable={false}
          data-feed-citation={itemId}
          aria-disabled={gone || undefined}
          // 编辑器里点原子节点默认是选中它，这里拦下来改成打开原文
          onMouseDown={(e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); }}
          onClick={openItem}
          className={cn(
            'mx-px align-super text-[10px] tabular-nums rounded-sm px-1',
            gone
              ? 'cursor-default bg-muted text-muted-foreground/60'
              : 'cursor-pointer bg-primary/10 text-primary hover:outline-2 hover:outline hover:outline-primary/25 hover:outline-offset-1',
          )}
        >
          {seq}
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="bottom"
          className={cn(
            'w-[320px] rounded-lg border border-border bg-background p-2.5 shadow-none backdrop-blur-none',
            !gone && item && 'cursor-pointer hover:bg-muted/60',
          )}
          // 浮层整块可点：和点角标一样开原文
          onClick={item && !gone ? openItem : undefined}
          onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
        >
          {gone ? (
            <div className="text-[11px] text-muted-foreground">这条已删除</div>
          ) : !item ? (
            <div className="text-[11px] text-muted-foreground">读取中…</div>
          ) : (
            <>
              <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
                <span className="min-w-0 truncate">{feed?.title ?? '未知来源'}</span>
                {when && <span className="shrink-0">· {when}</span>}
              </div>
              <div className="mt-1 text-xs font-semibold leading-[1.45] text-foreground line-clamp-2">{item.title}</div>
              {item.summary && (
                <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground line-clamp-2">{item.summary}</div>
              )}
            </>
          )}
        </PopoverContent>
      </Popover>
    </NodeViewWrapper>
  );
}
