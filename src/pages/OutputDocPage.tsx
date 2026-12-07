/**
 * OutputDocPage — 一篇输出文档的编辑页（输出 tab · 批 1，接多栏与关系图批 3）
 *
 * 版面照 WikiPage：顶栏返回 + 标题 + 保存状态，正文是常驻编辑器，没有编辑/保存按钮。
 * 区别有两处：正文是整份文件（没有 wiki 页头那套约束，自由创作），标题就是文件名，
 * 在顶栏直接改（回车/失焦提交，重名冲突就还原并提示）。
 *
 * 顶栏之下整块交给 WikiPageShell：输出文档也是索引里的一页（第五类），正文里的 `[[链接]]`
 * 宽屏开预览栏并列，右栏使用同一地图；已保存正文中的引用决定地图的已引用状态，
 * 地图可将相关页面继续引用进正文，不再跟随编辑光标切换焦点。
 * 刚新建的文档索引里还没有（全量重建有延迟），那一刻退回单栏编辑器，同时排一次单页增量，
 * 索引补上就自然切进外壳——不伪造页面对象。
 *
 * 保存复用 useWikiAutoSave：输出文档也在 wiki 根里，落盘与 git 提交本来就该走同一条路
 * （停笔 800ms 落盘、再静置 6s 提交）。改名前先 flush——欠着的落盘要落在旧文件上，
 * 否则改完名它会把旧文件重新写出来。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft } from '@/components/ui/icons';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { useWikiStore } from '@/stores/wikiStore';
import { outputTitle, readOutputDoc, renameOutputDoc, validateOutputTitle } from '@/services/output/outputService';
import { OutputEditor } from '@/components/output/OutputEditor';
import type { OutputMapContext } from '@/components/wiki/KnowledgeMap';
import { citedRels, parseCitedBlocks } from '@/services/wiki/outputReferences';
import type { WikiEditorHandle } from '@/components/wiki/WikiEditor';
import { useWikiAutoSave, type WikiSaveState } from '@/components/wiki/useWikiAutoSave';
import { WikiPageShell } from '@/components/wiki/WikiPageShell';
import type { OpenBook } from '@/components/wiki/peekContext';
import { buildNameIndex } from '@/services/wiki/pageView';
import { useWikiIndexLoader, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStructure } from '@/hooks/data';
import { cn } from '@/lib/utils';
import { needsDragRegion } from '@/lib/platform';
import { LoadingVeil } from '@/components/LoadingVeil';

/** 顶栏那行状态：只报，不请用户动手 */
const SAVE_LABEL = {
  saved: 'common.saved',
  pending: 'common.unsaved',
  saving: 'common.saving',
  error: 'common.saveFailed',
} as const satisfies Record<WikiSaveState, string>;

export function OutputDocPage({ rel, onBack, onRenamed, onOpenPage, onOpenBook, onBrowse }: {
  rel: string;
  onBack: () => void;
  /** 改名换了文件路径：外壳要把当前这一屏的 rel 换掉 */
  onRenamed: (nextRel: string) => void;
  /** 正文/关系图里点到别的页面：整页跳过去（宽屏的预览栏由 WikiPageShell 自己接） */
  onOpenPage: (rel: string) => void;
  /** 关系图里来源节点下的原文 chip：开整屏阅读页 */
  onOpenBook: OpenBook;
  /** 地图无引用空态里的「浏览知识库」：切到问题 tab */
  onBrowse: () => void;
}) {
  const { t } = useTranslation('editor');
  const root = useWikiStore(s => s.root);
  const setDirty = useWikiStore(s => s.setDirty);
  const refreshTree = useWikiStore(s => s.refreshTree);
  useWikiIndexLoader();
  // 结构视图：只改正文的保存（含本页自己）不让整页重渲
  const index = useWikiStructure();
  const syncPages = useWikiIndexStore(s => s.syncPages);
  const applyDraft = useWikiIndexStore(s => s.applyDraft);
  const names = useMemo(() => buildNameIndex(index), [index]);
  const page = index.byRel.get(rel);

  /** 磁盘上已知的那一版 */
  const [content, setContent] = useState('');
  /** 编辑器里的正文（markdown） */
  const [draft, setDraft] = useState('');
  const [title, setTitle] = useState(() => outputTitle(rel));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  /** `[[` 补全菜单开着：这期间不落盘 */
  const [suggesting, setSuggesting] = useState(false);
  // 编辑器只在挂载时吃一次正文，换文档/重读靠这个 key 重建
  const [editorKey, setEditorKey] = useState(0);
  // 地图的「引用」把 `[[页面]]` 插到正文原选择处
  const editorRef = useRef<WikiEditorHandle>(null);

  const outputMap = useMemo<OutputMapContext>(() => {
    return {
      citedRels: new Set(citedRels(index, rel)),
      citedBlocks: parseCitedBlocks(content, names),
      onCite: target => {
        if (!editorRef.current) return;
        editorRef.current.insertWikiLink(target.title);
        toast(i18n.t('editor:outputDoc.inserted'), { duration: 1500 });
      },
      onBrowse,
    };
  }, [index, rel, content, names, onBrowse]);

  const { state: saveState, flush } = useWikiAutoSave({
    root,
    rel,
    text: draft,
    baseline: content,
    enabled: !loading && !error,
    // 补全菜单开着时先别落盘：半截的 `[[` 没必要进 git（内容仍记着，flush 不会丢）
    paused: suggesting,
    onSaved: useCallback((text: string) => {
      setContent(text);
      // 正文里新写的 `[[链接]]` 先并进缓存，关系图不等文件监听就跟上（与 useWikiDocument 同一做法）；服务随后以盘为准
      applyDraft(rel, text);
    }, [applyDraft, rel]),
  });

  // 刚新建的文档还不在索引里：请服务立刻读这一页，索引补上就切进多栏外壳
  useEffect(() => {
    if (!page) void syncPages([rel]);
  }, [page, rel, syncPages]);

  // 只有真的存失败了才算「有未保存的修改」——那时才该拦导航（与 WikiPage 同一口径）
  useEffect(() => {
    setDirty(saveState === 'error');
    return () => setDirty(false);
  }, [saveState, setDirty]);

  useEffect(() => {
    let alive = true;
    if (!root) { setLoading(false); setError(i18n.t('editor:common.noWikiRoot')); return; }
    setLoading(true);
    setError(null);
    readOutputDoc(root, rel)
      .then(text => {
        if (!alive) return;
        setContent(text);
        setDraft(text);
        setTitle(outputTitle(rel));
        setEditorKey(k => k + 1);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof Error ? e.message : i18n.t('editor:common.readFailed'));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [root, rel]);

  // 改名 = 新名字建一份 + 删旧的（见 outputService）。非法或重名都还原标题，不动磁盘。
  const commitTitle = useCallback(async () => {
    const next = title.trim();
    const current = outputTitle(rel);
    if (!root || next === current) { setTitle(current); return; }
    const reason = validateOutputTitle(next);
    if (reason) {
      toast.error(reason);
      setTitle(current);
      return;
    }
    setRenaming(true);
    try {
      // 欠着的落盘要落在旧文件上，否则改完名它会把旧文件重新写出来
      await flush();
      const nextRel = await renameOutputDoc(root, rel, next);
      await refreshTree();
      // 换了文件路径：请服务对新旧两个路径立刻对一遍
      await syncPages([rel, nextRel]);
      onRenamed(nextRel);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : i18n.t('editor:outputDoc.renameFailed'));
      setTitle(current);
    } finally {
      setRenaming(false);
    }
  }, [title, rel, root, flush, refreshTree, syncPages, onRenamed]);

  const titleInput = useRef<HTMLInputElement>(null);
  const prepareMap = async () => {
    if (!await flush()) throw new Error(t('common.saveFailed'));
  };

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 顶栏：返回 + 标题（可改） + 保存状态。有原生标题栏的窗口（Tauri 的 Windows）不用拖拽区 */}
      <div
        data-tauri-drag-region={needsDragRegion ? 'deep' : undefined}
        className={cn(
          'flex items-center gap-2 h-14 pt-2 shrink-0 px-3 border-b border-border',
        )}
      >
        <button
          onClick={onBack}
          title={t('outputDoc.back')}
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="size-3.5" />
        </button>
        <input
          ref={titleInput}
          value={title}
          disabled={renaming}
          onChange={e => setTitle(e.target.value)}
          onBlur={() => void commitTitle()}
          onKeyDown={e => {
            if (e.key === 'Enter') titleInput.current?.blur();
            if (e.key === 'Escape') { setTitle(outputTitle(rel)); titleInput.current?.blur(); }
          }}
          title={t('outputDoc.titleHint')}
          className="flex-1 min-w-0 h-7 px-1.5 rounded-md bg-transparent text-ui font-semibold outline-none hover:bg-muted focus:bg-muted transition-colors"
        />
        <span
          title={t('outputDoc.autoSaveHint')}
          className={cn(
            'shrink-0 text-meta tabular-nums transition-colors',
            saveState === 'error' ? 'text-destructive' : 'text-fg-4',
          )}
        >
          {t(SAVE_LABEL[saveState])}
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="relative h-full"><LoadingVeil label={t('common.loading')} /></div>
        ) : error ? (
          <div className="h-full flex items-center justify-center text-ui text-muted-foreground">{error}</div>
        ) : page ? (
          // 标题与保存状态都在上面那条顶栏里，外壳的页头整块不要（header 给 null）
          <WikiPageShell
            page={page}
            title={outputTitle(rel)}
            header={null}
            index={index}
            names={names}
            onOpenPage={onOpenPage}
            onOpenBook={onOpenBook}
            beforeOpenMap={prepareMap}
            outputMap={outputMap}
            body={openLink => (
              <OutputEditor
                key={`${rel}:${editorKey}`}
                markdown={content}
                onChange={setDraft}
                rel={rel}
                onOpenPage={openLink}
                onOpenBook={onOpenBook}
                onSuggestingChange={setSuggesting}
                editorRef={editorRef}
              />
            )}
          />
        ) : (
          <div className="h-full overflow-y-auto px-6 py-5">
            <div>
              <OutputEditor
                key={`${rel}:${editorKey}`}
                markdown={content}
                onChange={setDraft}
                rel={rel}
                onOpenPage={onOpenPage}
                onOpenBook={onOpenBook}
                onSuggestingChange={setSuggesting}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
