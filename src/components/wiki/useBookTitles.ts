/**
 * useBookTitles — 把页头里的 book_id 翻成书名（问题导向知识库 · 局部关系图）
 *
 * 关系图上的原文节点、概念 / 实体页尾的资料都要报书名，一屏可能有十几个 book_id，
 * 所以一次批量查（getBookDigests 只拉 id/title，不背整个书库的封面）。
 *
 * 三态由调用方自己组合：loaded 之前是「还没查回来」（先出占位），loaded 之后 titles 里
 * 没有的那些就是「书已不在书库」（灰态、不给点）。
 */

import { useEffect, useState } from 'react';
import { getBookDigests } from '@/services/bookService';

export interface BookTitles {
  titles: Map<string, string>;
  loaded: boolean;
}

export function useBookTitles(bookIds: string[]): BookTitles {
  // 依赖钉在这个字符串上：调用方每次渲染都会给一个新数组，按内容比才不会反复查库
  const key = [...new Set(bookIds)].sort().join(',');
  const [state, setState] = useState<BookTitles>({ titles: new Map(), loaded: key === '' });

  useEffect(() => {
    const ids = key === '' ? [] : key.split(',');
    if (ids.length === 0) {
      setState({ titles: new Map(), loaded: true });
      return;
    }
    let alive = true;
    setState(prev => ({ titles: prev.titles, loaded: false }));
    getBookDigests(ids)
      .then(digests => {
        if (alive) setState({ titles: new Map(digests.map(d => [d.id, d.title])), loaded: true });
      })
      // 查不到就当书不在书库：chip 出灰态，不该把整块关系图带崩
      .catch(() => { if (alive) setState({ titles: new Map(), loaded: true }); });
    return () => { alive = false; };
  }, [key]);

  return state;
}
