/**
 * PeekColumn — 主栏右侧的预览栏（局部关系图 · 多栏并置）
 *
 * 点关系图节点开出来的那一栏：默认与主栏一样可写——所见即所得编辑器、停笔自动保存；
 * 主题资料栏打开的侧预览则传 readOnly，只渲染内容，不创建编辑草稿。
 * 栏头报保存状态（读-改-存-审那一整套都在 useWikiDocument 里，两栏共用同一只钩子）。
 * 有待审查改动时同样先审查再写：正文退回逐块只读 + 批注，在栏内就能保留/撤销/全部保留。
 * 栏头的「在本页打开」不再是唯一的编辑出口，它是进正式页（源码模式、返回栈那些）的入口。
 */

import { useEffect, useMemo, useState } from 'react';
import { ExternalLink, Pin, X } from 'lucide-react';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { formatMonthDayFromMs, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { ColumnFrame } from './ColumnFrame';
import { ReviewBody } from './ReviewBody';
import { ReviewDirtyBar } from './ReviewAnnotation';
import type { OpenPeek } from './peekContext';
import { SAVE_LABEL, useWikiDocument } from './useWikiDocument';
import { WikiEditor } from './WikiEditor';
import { TYPE_META, typeDotClass } from './wikiVisuals';

export function PeekColumn({ rel, page, names, width, pinned, focused, readOnly = false, onFocusIn, onClose, onTogglePin, onOpenPage, onOpenPeek, onOpenBook, locate, onLocated }: {
  rel: string;
  /** 不在索引里（悬空）时为 undefined */
  page: WikiPage | undefined;
  names: WikiNameIndex;
  /** 栏宽（px）：外壳按栏数算好统一发 */
  width: number;
  pinned: boolean;
  /** 右栏正在讲这一栏 */
  focused?: boolean;
  /** 主题资料栏打开的侧预览只读，不产生任何草稿或 dirty。 */
  readOnly?: boolean;
  /** 栏内被点/被聚焦：告诉外壳把右栏切到这一页 */
  onFocusIn?: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  /** 在本页打开：进正式页，源码模式、返回栈这些只有那边有 */
  onOpenPage: () => void;
  onOpenBook?: (bookId: string) => void;
  /** 预览栏正文里的 wiki 链接同样开新栏，不跳转 */
  onOpenPeek: OpenPeek;
  /** 从出处角标过来的定位：编辑器建好后滚到这一段并高亮 */
  locate?: { blockId: string; seq: number };
  /** 定位完回调一次：锚点用完就清，这一栏之后重建（存盘重载、审查完）才不会又滚一遍 */
  onLocated?: () => void;
}) {
  const doc = useWikiDocument(rel);
  const { content, draft, setDraft, loading, error, editorKey, editable, review, saveState } = doc;
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  // 与主栏同款：打开有未审查改动的页面时批注默认展开；换页重新展开
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [rel]);

  const type = page ? TYPE_META[page.type] : null;
  const updated = page ? formatMonthDayFromMs(page.mtimeMs) : null;
  const dirty = review.state === 'dirty';

  return (
    <ColumnFrame
      width={width}
      dataPeek={rel}
      focused={focused}
      onFocusIn={onFocusIn}
      dot={page ? typeDotClass(page.type) : undefined}
      title={page?.title ?? rel}
      titleHint={rel}
      accent={pinned}
      bodyClassName="px-4 pt-3.5 pb-5"
      actions={
        <>
          <HeadButton label="在本页打开" onClick={onOpenPage}>
            <ExternalLink className="h-3.5 w-3.5" />
          </HeadButton>
          <HeadButton label={pinned ? '取消固定' : '固定'} active={pinned} onClick={onTogglePin}>
            <Pin className="h-3.5 w-3.5" />
          </HeadButton>
          <HeadButton label="关闭" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </HeadButton>
        </>
      }
    >
      {!page ? (
        <div className="text-[12px] text-muted-foreground">库中没有这个页面</div>
      ) : (
        <>
          <div className="text-[12px] text-muted-foreground">
            {type?.label} ·{' '}
            <span className={cn(saveState === 'error' && 'text-danger')} title="自动保存：停笔即落盘，稍后记入 git">
              {SAVE_LABEL[saveState]}
            </span>
            {updated ? ` · ${updated}更新` : ''}
          </div>
          <div className="mt-3">
            {loading ? (
              <div className="text-[12px] text-muted-foreground">加载中…</div>
            ) : error ? (
              <div className="text-[12px] text-danger">读取失败</div>
            ) : (
              <>
                {dirty && (
                  <ReviewDirtyBar
                    count={review.changes.length}
                    open={annotationsOpen}
                    onToggle={() => setAnnotationsOpen(v => !v)}
                    busy={review.busy}
                    // 全部保留 = 快照对齐到当前全文：磁盘一个字不动，批注清空，正文随即恢复可写
                    onAcceptAll={review.markSeen}
                  />
                )}
                <ReviewBody
                  onOpenBook={onOpenBook}
                  content={content}
                  body={body}
                  editor={editable && !readOnly ? (
                    <WikiEditor
                      onOpenBook={onOpenBook}
                      key={`${rel}:${editorKey}`}
                      body={draft}
                      onChange={setDraft}
                      document={doc.document}
                      onDocumentChange={doc.setDocument}
                      names={names}
                      rel={rel}
                      fromType={page.type}
                      onOpenPage={onOpenPeek}
                      onSuggestingChange={doc.setSuggesting}
                      locate={locate}
                      onLocated={onLocated}
                      // 输出页的 `/` 菜单多一项「标题 1」：它的一级标题归正文，不像 wiki 页归页头
                      kind={page.type === 'output' ? 'output' : 'wiki'}
                    />
                  ) : undefined}
                  names={names}
                  fromType={page.type}
                  rel={rel}
                  changes={dirty && annotationsOpen ? review.changes : []}
                  busy={review.busy}
                  onAccept={review.accept}
                  onRevert={review.revert}
                  onOpenPage={onOpenPeek}
                />
              </>
            )}
          </div>
        </>
      )}
    </ColumnFrame>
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
