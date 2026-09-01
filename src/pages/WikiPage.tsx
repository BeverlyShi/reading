/**
 * WikiPage — wiki 页面（wiki 区域 · 批 1，版面见批 2b，无模式编辑见编辑器批 3）
 *
 * 没有「编辑」按钮：页面打开就是可写的，点哪儿光标就落哪儿（Notion/飞书那种无模式编辑）。
 * 正文位置放的是常驻编辑器，外面那圈版面（页头、元信息、关系图、审查条）照旧由
 * WikiReadingView 出。另留一个「源码」逃生口切成纯 textarea，改的仍是同一份正文草稿。
 *
 * 保存也没有按钮：停笔 800ms 落盘、再静置 6s 提交一次 git（见 useWikiAutoSave），
 * 换页面/失焦/卸载前 flush。顶栏只报状态，不请用户点。
 *
 * 审查在这一层持有（不在 WikiReadingView 里）：保存要把审查快照一并推进，两者必须在同一次
 * 渲染里一起变——否则中间会闪一帧「有未审查改动」，正文被切成只读批注视图，编辑器连同光标
 * 一起没了。审查只针对应用外面改的内容，用户自己写的从不进审查流（见 usePageReview）。
 * 反过来，真有待审查的改动时正文只读：先审查再写，免得两边的改动混在一起。
 *
 * 页头（frontmatter）与文件末尾的空白永远由这里逐字节原样拼回——磁盘 markdown 是唯一
 * 事实源，没编辑过的字节不许动。文件可能被外部 agent 改写，所以窗口重新聚焦时重读一次，
 * 但手上还有没落盘的改动时不重读。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { ChevronLeft, Code2, Eye } from 'lucide-react';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { buildNameIndex } from '@/services/wiki/pageView';
import { readFile } from '@/services/wiki/wikiService';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { WikiEditor } from '@/components/wiki/WikiEditor';
import { WikiReadingView } from '@/components/wiki/WikiReadingView';
import { usePageReview } from '@/components/wiki/usePageReview';
import { useOpenPeekOrNavigate } from '@/components/wiki/peekContext';
import { useWikiAutoSave, type WikiSaveState } from '@/components/wiki/useWikiAutoSave';
import { cn } from '@/lib/utils';

/**
 * 把整份文件切成「页头 + 正文 + 文末空白」三段：编辑器只碰中间那段，
 * 另外两段保存时原样拼回。body 一定是 text 的后缀，所以 head 直接按长度切就够。
 */
function splitEditable(text: string): { head: string; body: string; tail: string } {
  const { body } = splitFrontmatter(text);
  const head = text.slice(0, text.length - body.length);
  const tail = /\s*$/.exec(body)?.[0] ?? '';
  return { head, body: body.slice(0, body.length - tail.length), tail };
}

/**
 * 编辑器外面这一薄层只为拿到「开预览栏」：节点在 WikiPage 里构造，却渲染在 WikiPageShell 的
 * 栏区子树里，context 只有站在那个位置才读得到。于是正文里的 `[[链接]]` 宽屏点开一栏（与
 * 只读态一致），窄屏（外壳不给 provider）照旧整页跳转。
 */
function EditorSlot({ onOpenPage, ...rest }: ComponentProps<typeof WikiEditor>) {
  const openLink = useOpenPeekOrNavigate(onOpenPage);
  return <WikiEditor {...rest} onOpenPage={openLink} />;
}

/** 顶栏那行状态：只报，不请用户动手 */
const SAVE_LABEL: Record<WikiSaveState, string> = {
  saved: '已保存',
  pending: '未保存',
  saving: '保存中',
  error: '保存失败',
};

export function WikiPage({ rel, onBack, onOpenPage, onOpenBook }: {
  rel: string;
  onBack: () => void;
  /** 正文里的 wiki 链接、元信息里的关联页都走它跳转 */
  onOpenPage: (rel: string) => void;
  /** 来源页背后的书：页头「回原文」与关系图上的书籍 chip 走它开整屏阅读页 */
  onOpenBook: (bookId: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const setDirty = useWikiStore(s => s.setDirty);
  // 编辑器的 NodeView 要靠它认 `[[链接]]`：与阅读态同一份索引，两态判断口径一致
  const { index, updatePageSoon } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);
  const pageType = index.byRel.get(rel)?.type;

  const [content, setContent] = useState('');
  /** 正文草稿（不含页头、不含文末空白） */
  const [draft, setDraft] = useState('');
  const [source, setSource] = useState(false);
  // 编辑器只在挂载时吃一次正文，换页面/换模式/外部改写都靠这个 key 重建
  const [editorKey, setEditorKey] = useState(0);
  const [loading, setLoading] = useState(true);
  /** `[[` 补全菜单开着：这期间不落盘 */
  const [suggesting, setSuggesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastFocusReadAt = useRef(0);

  // 正文那段（body）由 draft 持有，这里只要页头与文末空白，保存时原样拼回
  const { head, tail } = useMemo(() => splitEditable(content), [content]);
  // 存回磁盘的整份文件：页头与文末空白照旧，中间换成草稿
  const composed = head + draft.replace(/\s+$/, '') + tail;
  const unsaved = !loading && !error && composed !== content;

  /** 撤销一条 AI 改动会改写磁盘文件，新全文直接顶上来，省一次回读 */
  const applyExternalContent = useCallback((next: string) => {
    setContent(next);
    setDraft(splitEditable(next).body);
    setEditorKey(k => k + 1);
  }, []);

  const review = usePageReview(rel, content, pageType, applyExternalContent);
  // 有待审查改动 = 先审查再写：正文只读，处理完（或点「全部保留」）自动恢复
  const editable = review.state !== 'dirty';

  const { state: saveState } = useWikiAutoSave({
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
      review.noteUserSave(text);
      // 正文里新写的 `[[链接]]` 得让全库索引看见，关系图才跟得上；攒一下只重读这一页，不为每次落盘扫全库
      updatePageSoon(rel);
    }, [review, updatePageSoon, rel]),
  });

  // 只有真的存失败了才算「有未保存的修改」——那时才该拦导航。
  // 正常情况改动最多在盘外待 800ms，外壳不必为此弹确认。
  useEffect(() => {
    setDirty(saveState === 'error');
    return () => setDirty(false);
  }, [saveState, setDirty]);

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
        setDraft(splitEditable(text).body);
        setSource(false);
        setEditorKey(k => k + 1);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : '读取失败');
      })
      .finally(() => { if (alive) setLoading(false); });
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

  // 两种编辑模式共用同一份正文草稿，来回切带着还没落盘的改动
  const toggleSource = useCallback(() => {
    setSource(prev => {
      if (prev) setEditorKey(k => k + 1);
      return !prev;
    });
  }, []);

  const editor = (
    <EditorSlot
      key={`${rel}:${editorKey}`}
      body={draft}
      onChange={setDraft}
      names={names}
      rel={rel}
      fromType={pageType}
      onOpenPage={onOpenPage}
      onSuggestingChange={setSuggesting}
    />
  );

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 顶栏：返回 + 文件名 + 源码开关 + 保存状态。pt-4 让开 macOS overlay 标题栏那条 */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 h-12 shrink-0 px-3 pt-4 border-b border-border"
      >
        <button
          onClick={onBack}
          title="返回"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-0 text-sm font-semibold truncate" title={rel}>{rel}</div>
        {/* 源码是逃生口：所见即所得渲染不了或改不动的地方，切过去直接改正文原文 */}
        <button
          onClick={toggleSource}
          title={source ? '回到所见即所得' : '改源码'}
          className={cn(
            'w-7 h-7 shrink-0 flex items-center justify-center rounded-md transition-colors',
            source
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground/60 hover:bg-muted hover:text-foreground',
          )}
        >
          {source ? <Eye className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
        </button>
        <span
          title="自动保存：停笔即落盘，稍后记入 git"
          className={cn(
            'shrink-0 text-[12px] tabular-nums transition-colors',
            saveState === 'error' ? 'text-danger' : 'text-muted-foreground/70',
          )}
        >
          {SAVE_LABEL[saveState]}
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">读取中…</div>
        ) : error ? (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">{error}</div>
        ) : source ? (
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            // 源码模式是逃生口，但一样守「先审查再写」
            readOnly={!editable}
            spellCheck={false}
            className="w-full h-full resize-none bg-background px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground outline-none"
          />
        ) : (
          <WikiReadingView
            rel={rel}
            content={content}
            onOpenPage={onOpenPage}
            onOpenBook={onOpenBook}
            review={review}
            editor={editable ? editor : undefined}
          />
        )}
      </div>
    </div>
  );
}
