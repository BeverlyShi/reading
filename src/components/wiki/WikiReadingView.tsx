/**
 * WikiReadingView — wiki 页面阅读态的版面（问题导向知识库 · 批 2b）
 *
 * 版面按页面类型分化：问题页左右两栏（正文 + 元信息），来源/概念/实体三类共用单栏版面，
 * 索引之外的页（log.md / CLAUDE.md / 四目录外）退回纯正文。
 * 四类页面一律先剥 frontmatter 再渲染——页头是给 agent 看的，不该出现在正文里。
 *
 * 编辑态不归这里管（WikiPage 仍是整文件 textarea，含页头）。
 */

import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import {
  buildNameIndex,
  conflictPages,
  formatMonthDay,
  formatMonthDayFromMs,
  mergedFromEntries,
  relatedConceptPages,
  type WikiNameIndex,
} from '@/services/wiki/pageView';
import type { PageEditors } from '@/services/wiki/pageAttribution';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { EditorAvatars, editorsLabel } from './EditorAvatars';
import { RelationGraph } from './RelationGraph';
import { WikiMarkdown } from './WikiMarkdown';
import { STATUS_DOT, TYPE_META } from './wikiVisuals';

export function WikiReadingView({ rel, content, onOpenPage }: {
  rel: string;
  /** 磁盘原文（含页头），渲染前在这里剥 */
  content: string;
  onOpenPage: (rel: string) => void;
}) {
  const { index, attribution } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  const page = index.byRel.get(rel) ?? null;

  if (page?.type === 'question') {
    return (
      <QuestionLayout
        page={page}
        body={body}
        index={index}
        names={names}
        editors={attribution?.get(rel)}
        onOpenPage={onOpenPage}
      />
    );
  }
  if (page) {
    return <MaterialLayout page={page} body={body} index={index} names={names} onOpenPage={onOpenPage} />;
  }
  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        <WikiMarkdown body={body} names={names} rel={rel} onOpenPage={onOpenPage} />
      </div>
    </div>
  );
}

// ── 问题页：左正文 + 右元信息 ──────────────────────────────────────────────

function QuestionLayout({ page, body, index, names, editors, onOpenPage }: {
  page: WikiPage;
  body: string;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 这一页被谁编辑过；没有记录就不出那一行 */
  editors?: PageEditors;
  onOpenPage: (rel: string) => void;
}) {
  const conflicts = useMemo(() => conflictPages(page, index, names), [page, index, names]);
  const concepts = useMemo(() => relatedConceptPages(page, index, names), [page, index, names]);
  const editorsText = editors ? editorsLabel(editors) : null;

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[1180px] mx-auto">
        <PageHeader page={page} names={names} onOpenPage={onOpenPage} />
        {/* 窄窗口（<1024px）右栏落到正文下方 */}
        <div className="mt-5 flex flex-col lg:flex-row gap-8">
          <div className="flex-1 min-w-0">
            {conflicts.length > 0 && <ConflictBanner pages={conflicts} onOpenPage={onOpenPage} />}
            <WikiMarkdown body={body} names={names} fromType={page.type} rel={page.rel} onOpenPage={onOpenPage} />
          </div>
          <aside className="w-full lg:w-[400px] shrink-0 space-y-4">
            <RelationGraph page={page} index={index} onOpenPage={onOpenPage} />
            <div className="flex items-center gap-2">
              <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[page.status]}`} />
              <span className="text-[12px] text-muted-foreground">{page.status}</span>
            </div>
            {/* 审查三态行留槽（批 4）：数据没到之前不出那一行 */}
            {editorsText && (
              <div className="flex items-center gap-2">
                <EditorAvatars editors={editors} />
                <span className="text-[12px] text-muted-foreground">{editorsText}</span>
              </div>
            )}
            {concepts.length > 0 && (
              <div>
                <div className="text-[12px] font-semibold text-muted-foreground mb-2">相关概念</div>
                <div className="flex flex-wrap gap-1.5">
                  {concepts.map(c => (
                    <button
                      key={c.rel}
                      onClick={() => onOpenPage(c.rel)}
                      title={c.rel}
                      className="h-6 px-2 rounded-full bg-muted text-[12px] text-foreground/80 hover:bg-muted/70 transition-colors"
                    >
                      {c.title}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}

/**
 * 页头：标题 + 时间 + 合并来源。时间优先报文件修改时间（页面被外部 agent 反复重写，
 * 「什么时候更新的」比「什么时候建的」有用），列树给不出 mtime 才退回 frontmatter 的创建日。
 */
function PageHeader({ page, names, onOpenPage }: {
  page: WikiPage;
  names: WikiNameIndex;
  onOpenPage: (rel: string) => void;
}) {
  const updated = formatMonthDayFromMs(page.mtimeMs);
  const created = formatMonthDay(page.createdAt);
  const merged = mergedFromEntries(page, names);

  return (
    <div>
      <h1 className="text-xl font-bold leading-snug break-words">{page.title}</h1>
      {updated
        ? <div className="mt-1.5 text-[12px] text-muted-foreground tabular-nums">{updated}更新</div>
        : created && <div className="mt-1.5 text-[12px] text-muted-foreground tabular-nums">{created}创建</div>}
      {merged.length > 0 && (
        <div className="mt-1 text-[12px] text-muted-foreground">
          合并自：
          {merged.map((m, i) => (
            <span key={`${m.name}-${i}`}>
              {i > 0 && '、'}
              {m.page ? (
                <button
                  onClick={() => onOpenPage(m.page!.rel)}
                  className="text-primary hover:underline"
                >
                  {m.page.title}
                </button>
              ) : m.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 矛盾提示条：默认只报数，展开才列对象（冲突多的时候不该顶掉正文） */
function ConflictBanner({ pages, onOpenPage }: {
  pages: WikiPage[];
  onOpenPage: (rel: string) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-4 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center gap-2 text-[13px] text-foreground"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" />
        <span className="flex-1 text-left">与 {pages.length} 个页面存在未裁决冲突</span>
        {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
      </button>
      {open && (
        <div className="mt-2 flex flex-col items-start gap-1 pl-[22px]">
          {pages.map(p => (
            <button
              key={p.rel}
              onClick={() => onOpenPage(p.rel)}
              title={p.rel}
              className="text-[12px] text-primary hover:underline"
            >
              {p.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── 来源 / 概念 / 实体：共用单栏版面 ───────────────────────────────────────

function MaterialLayout({ page, body, index, names, onOpenPage }: {
  page: WikiPage;
  body: string;
  index: WikiIndex;
  names: WikiNameIndex;
  onOpenPage: (rel: string) => void;
}) {
  const type = TYPE_META[page.type];

  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        <div className="flex items-center gap-2 mb-2">
          <span className={`w-1.5 h-1.5 rounded-full ${type.dot}`} />
          <span className="text-[12px] text-muted-foreground">{type.label}</span>
        </div>
        <PageHeader page={page} names={names} onOpenPage={onOpenPage} />
        {/* 反向跳回书籍已明确延后，这里只说明「关联着」这件事 */}
        {page.type === 'source' && page.bookId && (
          <div className="mt-1 text-[12px] text-muted-foreground">对应书籍已关联</div>
        )}
        <div className="mt-5">
          <WikiMarkdown body={body} names={names} fromType={page.type} rel={page.rel} onOpenPage={onOpenPage} />
        </div>
        {/* 单栏版面没有右栏，关系图落在正文之后（问题页在右栏，同一个组件） */}
        <div className="mt-6">
          <RelationGraph page={page} index={index} onOpenPage={onOpenPage} />
        </div>
      </div>
    </div>
  );
}
