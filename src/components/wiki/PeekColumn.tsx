/**
 * PeekColumn — 一个非主题标签的内容（标签页 · 主题工作区）
 *
 * 点链接、点关系图节点开出来的那一页：默认与主题页一样可写——所见即所得编辑器、停笔自动保存；
 * 主题资料栏打开的侧预览则传 readOnly，只渲染内容，不创建编辑草稿。
 * 正文上面那一行报类型与保存状态（读-改-存-审那一整套都在 useWikiDocument 里，各标签共用同一只钩子）。
 * 有待审查改动时同样先审查再写：正文退回逐块只读 + 批注，在这里就能保留/撤销/全部保留。
 * 卡片不再有栏头：标题、在本页打开、钉住、关闭全长在标签与标签右键菜单上，这里只出内容。
 */

import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { formatMonthDayFromMs, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { ColumnFrame } from './ColumnFrame';
import { ReviewBody } from './ReviewBody';
import { ReviewDirtyBar } from './ReviewAnnotation';
import type { OpenBook, OpenPeek } from './peekContext';
import { ExternalWriteBar } from './DocCard';
import { SAVE_LABEL, useWikiDocument } from './useWikiDocument';
import { WikiEditor } from './WikiEditor';
import { TYPE_META, typeDotClass } from './wikiVisuals';
import { LoadingVeil } from '@/components/LoadingVeil';

export function PeekColumn({ rel, page, names, className, readOnly = false, onFocusIn, onOpenPeek, onOpenBook, locate, onLocated }: {
  rel: string;
  /** 不在索引里（悬空）时为 undefined */
  page: WikiPage | undefined;
  names: WikiNameIndex;
  /** 内容体外层类名：内边距之外的事由外壳那张栏卡片管 */
  className?: string;
  /** 主题资料栏打开的侧预览只读，不产生任何草稿或 dirty。 */
  readOnly?: boolean;
  /** 卡片内被点/被聚焦：告诉外壳把焦点切到这一栏 */
  onFocusIn?: () => void;
  onOpenBook?: OpenBook;
  /** 这一页正文里的 wiki 链接：钉住就开新标签，否则在本标签内换页 */
  onOpenPeek: OpenPeek;
  /** 从出处角标过来的定位：编辑器建好后滚到这一段并高亮 */
  locate?: { blockId: string; seq: number };
  /** 定位完回调一次：锚点用完就清，这一页之后重建（存盘重载、审查完）才不会又滚一遍 */
  onLocated?: () => void;
}) {
  const { t } = useTranslation('page');
  const doc = useWikiDocument(rel);
  const { content, draft, setDraft, loading, error, editorKey, review, saveState } = doc;
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  // 与主题页同款：打开有未审查改动的页面时批注默认展开；换页重新展开
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [rel]);

  const type = page ? TYPE_META[page.type] : null;
  const updated = page ? formatMonthDayFromMs(page.mtimeMs) : null;
  const dirty = review.state === 'dirty';

  return (
    <ColumnFrame
      className={className}
      dataPeek={rel}
      onFocusIn={onFocusIn}
      // 内容区留白照原型：上 16、左右 24、下 24
      bodyClassName="px-6 pt-4 pb-6"
    >
      {!page ? (
        <div className="text-meta text-muted-foreground">{t('peek.missing')}</div>
      ) : (
        <>
          <div className="flex items-center gap-2 text-meta text-muted-foreground">
            {/* 类型色点原先在栏头上，栏头撤了就落到这一行：一眼看出这是哪一类页面 */}
            <span className={typeDotClass(page.type)} />
            <span className="min-w-0 truncate">
              {type?.label} ·{' '}
              <span className={cn(saveState === 'error' && 'text-destructive')} title={t('autosaveTitle')}>
                {SAVE_LABEL[saveState]}
              </span>
              {updated ? ` · ${t('updatedAt', { date: updated })}` : ''}
            </span>
          </div>
          <div className="mt-3">
            {loading ? (
              <div className="relative min-h-[120px]"><LoadingVeil label={t('loading')} /></div>
            ) : error ? (
              <div className="text-meta text-destructive">{t('readFailed')}</div>
            ) : (
              <>
                {doc.externalChange && (
                  <ExternalWriteBar
                    onLoadDisk={doc.loadExternalVersion}
                    onKeepMine={doc.keepLocalVersion}
                  />
                )}
                {dirty && (
                  <ReviewDirtyBar
                    open={annotationsOpen}
                    onToggle={() => setAnnotationsOpen(v => !v)}
                    busy={review.busy}
                    // 全部保留 = 快照对齐到当前全文：磁盘一个字不动，批注清空
                    onAcceptAll={review.acceptAll}
                  />
                )}
                <ReviewBody
                  onOpenBook={onOpenBook}
                  content={content}
                  body={body}
                  editor={!readOnly ? (
                    <WikiEditor
                      onOpenBook={onOpenBook}
                      key={`${rel}:${editorKey}`}
                      body={draft}
                      onChange={setDraft}
                      document={doc.document}
                      onDocumentChange={doc.setDocument}
                      onEdit={doc.onEdit}
                      names={names}
                      rel={rel}
                      fromType={page.type}
                      onOpenPage={onOpenPeek}
                      onSuggestingChange={doc.setSuggesting}
                      locate={locate}
                      onLocated={onLocated}
                      // 输出页的 `/` 菜单多一项「引用段落」（粘贴接管也只在输出页）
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
                  onAcceptAll={review.acceptAll}
                  onRevertAll={review.revertAll}
                  snapshot={review.snapshot}
                  onAcceptSnapshot={review.acceptSnapshot}
                  onCollapse={() => setAnnotationsOpen(false)}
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
