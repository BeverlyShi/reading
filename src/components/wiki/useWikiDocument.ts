/**
 * useWikiDocument — 一页 wiki 文档的读-改-存-审（wiki 编辑器 · 批 3，预览栏可编辑）
 *
 * 「打开一页 wiki 并且能改它」这件事的全部状态都在这里：从磁盘读、拿正文草稿、停笔自动落盘、
 * 审查态与保存态互相让路。主栏（WikiPage）与预览栏（PeekColumn）各挂一份实例，两处体验因此
 * 一致；每份实例各自 flush（换页/失焦/卸载），多栏同时编辑互不干扰。
 *
 * 保存也没有按钮：停笔 800ms 落盘、再静置 6s 提交一次 git（见 useWikiAutoSave），
 * 换页面/失焦/卸载前 flush。调用方只报状态，不请用户点。
 *
 * 审查在这一层持有（不在版面层）：保存要把审查快照一并推进，两者必须在同一次渲染里一起变——
 * 否则中间会闪一帧「有未审查改动」，正文被切成只读批注视图，编辑器连同光标一起没了。
 * 审查只针对应用外面改的内容，用户自己写的从不进审查流（见 usePageReview）。
 * 反过来，真有待审查的改动时正文只读（editable=false）：先审查再写，免得两边的改动混在一起。
 *
 * 页头（frontmatter）与文件末尾的空白永远由这里逐字节原样拼回——磁盘 markdown 是唯一
 * 事实源，没编辑过的字节不许动。文件可能被外部 agent 改写，所以窗口重新聚焦时重读一次，
 * 但手上还有没落盘的改动时不重读。
 *
 * 不管的两件事：wikiStore 的 dirty 是全局单值，多栏会互相覆盖，仍只由主栏管；
 * 源码模式也留在主栏（预览栏不给这个开关），切回所见即所得时调 rebuildEditor 重建编辑器。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { setQuestionBookIds, splitFrontmatter } from '@/services/wiki/frontmatter';
import { readFile } from '@/services/wiki/wikiService';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { usePageReview, type PageReview } from './usePageReview';
import { useWikiAutoSave, type WikiSaveState } from './useWikiAutoSave';

/**
 * 把整份文件切成「页头 + 正文 + 文末空白」三段：编辑器只碰中间那段，
 * 另外两段保存时原样拼回。body 一定是 text 的后缀，所以 head 直接按长度切就够。
 */
export function splitEditable(text: string): { head: string; body: string; tail: string } {
  const { body } = splitFrontmatter(text);
  const head = text.slice(0, text.length - body.length);
  const tail = /\s*$/.exec(body)?.[0] ?? '';
  return { head, body: body.slice(0, body.length - tail.length), tail };
}

/** 那行保存状态：只报，不请用户动手 */
export const SAVE_LABEL: Record<WikiSaveState, string> = {
  saved: '已保存',
  pending: '未保存',
  saving: '保存中',
  error: '保存失败',
};

export interface WikiDocument {
  /** 磁盘已知版（含页头） */
  content: string;
  /** 正文草稿（不含页头、不含文末空白） */
  draft: string;
  setDraft: (body: string) => void;
  /** 更新主题页的 book_ids 页头，不重建正文编辑器 */
  setBookIds: (bookIds: string[]) => void;
  /** 当前页头 + 正文草稿 + 文末空白，供输出等动作先 flush 后取同一版本 */
  fullText: string;
  loading: boolean;
  error: string | null;
  /** 编辑器重建 key：换页面/换模式/外部改写都靠它，与 rel 拼着用 */
  editorKey: number;
  /** 从源码模式切回来这种时刻手动重建一次编辑器 */
  rebuildEditor: () => void;
  /** 有待审查改动时为 false：先审查再写 */
  editable: boolean;
  review: PageReview;
  saveState: WikiSaveState;
  flush: () => Promise<boolean>;
  unsaved: boolean;
  /** `[[` 补全菜单开关：开着这期间不落盘 */
  setSuggesting: (active: boolean) => void;
  pageType: WikiPageType | undefined;
}

export function useWikiDocument(rel: string): WikiDocument {
  const root = useWikiStore(s => s.root);
  const { index, updatePageSoon } = useWikiIndex();
  const pageType = index.byRel.get(rel)?.type;

  const [content, setContent] = useState('');
  const [draft, setDraft] = useState('');
  // 主题资料关联只改页头；暂存的新页头让正文编辑器保持同一实例与选区
  const [headOverride, setHeadOverride] = useState<string | null>(null);
  // 导入回调可能早于首次 readFile 完成；先记住关联，读取成功后再套到那一版页头。
  const [pendingBookIds, setPendingBookIds] = useState<string[] | null>(null);
  // 编辑器只在挂载时吃一次正文，换页面/换模式/外部改写都靠这个 key 重建
  const [editorKey, setEditorKey] = useState(0);
  const [loading, setLoading] = useState(true);
  /** `[[` 补全菜单开着：这期间不落盘 */
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastFocusReadAt = useRef(0);

  // 正文那段（body）由 draft 持有，这里只要页头与文末空白，保存时原样拼回
  const { head: originalHead, tail } = useMemo(() => splitEditable(content), [content]);
  const head = headOverride ?? originalHead;
  // 存回磁盘的整份文件：页头与文末空白照旧，中间换成草稿
  const composed = head + draft.replace(/\s+$/, '') + tail;
  const unsaved = !loading && !error && composed !== content;

  /** 撤销一条 AI 改动会改写磁盘文件，新全文直接顶上来，省一次回读 */
  const applyExternalContent = useCallback((next: string) => {
    setContent(next);
    setHeadOverride(null);
    setDraft(splitEditable(next).body);
    setEditorKey(k => k + 1);
  }, []);

  const review = usePageReview(rel, content, pageType, applyExternalContent);
  // 有待审查改动 = 先审查再写：正文只读，处理完（或点「全部保留」）自动恢复
  const editable = review.state !== 'dirty';

  const { state: saveState, flush } = useWikiAutoSave({
    root,
    rel,
    text: composed,
    baseline: content,
    enabled: !loading && !error && editable,
    // 补全菜单开着时先别落盘：半截的 `[[` 没必要进 git（内容仍记着，flush 不会丢）
    paused: suggesting,
    onSaved: useCallback((text: string) => {
      // 基线跟上，dirty 归零；同时把审查快照推到这一版——自己写的不该变成待审查条目
      setContent(text);
      setHeadOverride(null);
      review.noteUserSave(text);
      // 正文里新写的 `[[链接]]` 得让全库索引看见，关系图才跟得上；攒一下只重读这一页，不为每次落盘扫全库
      updatePageSoon(rel);
    }, [review, updatePageSoon, rel]),
  });

  // 换文件（rel 变）= 整页重读。上一页欠着的落盘由 useWikiAutoSave 的 flush 负责
  useEffect(() => {
    let alive = true;
    if (!root) { setLoading(false); setError('尚未选择 Wiki 目录'); return; }
    setLoading(true);
    setError(null);
    readFile(root, rel)
      .then(text => {
        if (!alive) return;
        setContent(text);
        setHeadOverride(null);
        setDraft(splitEditable(text).body);
        setEditorKey(k => k + 1);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : '读取失败');
      })
      .finally(() => { if (alive) setLoading(false); });
    setPendingBookIds(null);
    return () => { alive = false; };
  }, [root, rel]);

  // 窗口重新聚焦时重读磁盘（2 秒内不重复读）：外部 agent 刚改完的内容切回来就能看见。
  // 手上还有没落盘的改动就不读——屏幕上那一版永远优先。内容真变了才重建编辑器，
  // 否则光标会无缘无故被打回开头。
  useEffect(() => {
    if (!root || unsaved || saveState !== 'saved') return;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusReadAt.current < 2000) return;
      lastFocusReadAt.current = now;
      readFile(root, rel)
        .then(text => {
          setContent(prev => {
            if (text === prev) return prev;
            setDraft(splitEditable(text).body);
            setEditorKey(k => k + 1);
            return text;
          });
        })
        .catch(() => { /* 文件可能刚被外部删掉/改名，静默留住当前内容即可 */ });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [root, rel, unsaved, saveState]);

  const rebuildEditor = useCallback(() => { setEditorKey(k => k + 1); }, []);
  const setBookIds = useCallback((bookIds: string[]) => {
    const ids = [...new Set(bookIds.map(id => id.trim()).filter(Boolean))];
    if (loading || error) {
      setPendingBookIds(ids);
      return;
    }
    const next = setQuestionBookIds(head + draft.replace(/\s+$/, '') + tail, ids);
    setHeadOverride(splitEditable(next).head);
  }, [draft, error, head, loading, tail]);

  useEffect(() => {
    if (loading || error || pendingBookIds === null) return;
    const next = setQuestionBookIds(composed, pendingBookIds);
    setHeadOverride(splitEditable(next).head);
    setPendingBookIds(null);
  }, [composed, error, loading, pendingBookIds]);

  return {
    content,
    draft,
    setDraft,
    setBookIds,
    fullText: composed,
    loading,
    error,
    editorKey,
    rebuildEditor,
    editable,
    review,
    saveState,
    flush,
    unsaved,
    setSuggesting,
    pageType,
  };
}
