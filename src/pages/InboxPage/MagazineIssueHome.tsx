/**
 * MagazineIssueHome — 外刊一期的「本期目录」首页：点开一期先到这里，不直接进第一页。
 *
 * 上面是刊头：封面、刊名、期号日期、篇数，「从头读」（看过某篇后多一个「接着读」）；
 * 下面按栏目分组：每个栏目挑一篇有图有导语的做头条（大图在左，标题、导语、署名在右），
 * 其余两列排开：衬线标题、两行导语、署名，有配图的右边带一张小图。点哪篇就从那篇进阅读器。
 * 配图自带的大片白边（题图常是下半截白底）按像素裁掉，见 trimImageWhitespace。
 * 右上角的收录按钮与阅读器里同一只（调用方经 cornerTools 传进来）。
 */
import type { ReactNode, SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DOC_H1 } from '@/components/wiki/docLayout';
import { cn } from '@/lib/utils';
import { trimImageWhitespace } from '@/hooks/epub/magazineContent';
import type { IssueArticle, IssueContents, IssueSection } from '@/services/feed/magazineIssue';

const SERIF = "Charter, 'Iowan Old Style', Georgia, 'Songti SC', serif";

/** 条目标题「The New Yorker 2026.11.30」→ 刊名 + 期号日期 */
export function splitIssueTitle(title: string): { name: string; date: Date | null } {
  const m = /^(.*?)\s*(\d{4})\.(\d{2})\.(\d{2})$/.exec(title.trim());
  if (!m) return { name: title, date: null };
  return { name: m[1], date: new Date(Number(m[2]), Number(m[3]) - 1, Number(m[4])) };
}

/** 图片载入后裁掉自带的白边 */
function trimOnLoad(e: SyntheticEvent<HTMLImageElement>) {
  trimImageWhitespace(e.currentTarget);
}

function LeadArticle({ article, onOpen }: { article: IssueArticle; onOpen: (href: string) => void }) {
  return (
    <button
      type="button"
      className="group grid w-full cursor-pointer grid-cols-1 gap-5 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-ring sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]"
      onClick={() => onOpen(article.href)}
    >
      {article.image && (
        <img src={article.image} alt="" onLoad={trimOnLoad} className="aspect-[16/10] w-full rounded-md bg-muted object-cover" />
      )}
      <div className={cn('min-w-0 self-center', !article.image && 'sm:col-span-2')}>
        <div className="text-base leading-tight font-semibold group-hover:underline" style={{ fontFamily: SERIF }}>
          {article.title}
        </div>
        {article.dek && <p className="mt-2 line-clamp-4 text-ui leading-relaxed text-fg-2">{article.dek}</p>}
        {article.byline && <div className="mt-2 truncate text-meta text-fg-4">{article.byline}</div>}
      </div>
    </button>
  );
}

function ArticleRow({ article, onOpen }: { article: IssueArticle; onOpen: (href: string) => void }) {
  return (
    <button
      type="button"
      className="group flex w-full cursor-pointer gap-4 border-t border-border-soft py-3.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
      onClick={() => onOpen(article.href)}
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm leading-snug font-semibold group-hover:underline" style={{ fontFamily: SERIF }}>
          {article.title}
        </div>
        {article.dek && <p className="mt-1 line-clamp-2 text-ui leading-relaxed text-fg-2">{article.dek}</p>}
        {article.byline && <div className="mt-1.5 truncate text-meta text-fg-4">{article.byline}</div>}
      </div>
      {article.image && (
        <img src={article.image} alt="" loading="lazy" onLoad={trimOnLoad} className="size-[72px] shrink-0 rounded-md bg-muted object-cover" />
      )}
    </button>
  );
}

/** 一个栏目：先挑有图又有导语的做头条，没有再退到只有图的；都没有就全是普通行 */
function IssueSectionBlock({ section, onOpen }: { section: IssueSection; onOpen: (href: string) => void }) {
  let leadIdx = section.articles.findIndex(a => a.image && a.dek);
  if (leadIdx < 0) leadIdx = section.articles.findIndex(a => a.image);
  const lead = leadIdx >= 0 ? section.articles[leadIdx] : null;
  const rest = lead ? section.articles.filter((_, i) => i !== leadIdx) : section.articles;
  return (
    <section className="pt-7" aria-label={section.title || undefined}>
      {section.title && (
        // design-token-exception: 栏目名用杂志红，和阅读器里文章顶上的栏目名（magazineContent 的 kicker）一致
        <h2 className="mb-1 flex items-baseline gap-2 text-meta font-semibold tracking-wide text-[#b3261e] uppercase">
          {section.title}
          <span className="font-normal text-fg-4 normal-case">{section.articles.length}</span>
        </h2>
      )}
      {lead && <LeadArticle article={lead} onOpen={onOpen} />}
      {rest.length > 0 && (
        <div className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
          {rest.map((article, ai) => <ArticleRow key={`${ai}-${article.href}`} article={article} onOpen={onOpen} />)}
        </div>
      )}
    </section>
  );
}

export function MagazineIssueHome({ title, cover, contents, lastRead, cornerTools, onOpen }: {
  title: string;
  cover?: string;
  contents: IssueContents;
  /** 这次看过的最后一篇：有就多一个「接着读」 */
  lastRead?: { title: string; href: string } | null;
  cornerTools?: ReactNode;
  /** 进阅读器：href 不给就从头读 */
  onOpen: (href?: string) => void;
}) {
  const { t, i18n } = useTranslation('feeds');
  const { name, date } = splitIssueTitle(title);
  const dateLabel = date
    ? t('magazine.issueDate', { date: date.toLocaleDateString(i18n.language, { year: 'numeric', month: 'long', day: 'numeric' }) })
    : title;
  const namedSections = contents.sections.filter(s => s.title).length;

  return (
    <div className="relative h-full bg-background">
      {cornerTools && (
        <div className="absolute top-2 right-5 z-10 flex items-center rounded-md bg-background/90">{cornerTools}</div>
      )}
      <div className="h-full overflow-y-auto px-7 pt-14 pb-24">
        <div className="mx-auto w-full max-w-[860px]">
          <header className="flex gap-6 border-b border-border pb-7">
            {cover && (
              <img
                src={cover}
                alt=""
                className="h-[188px] w-[138px] shrink-0 rounded-md bg-muted object-cover shadow-[0_6px_20px_rgba(0,0,0,0.14)]"
              />
            )}
            <div className="flex min-w-0 flex-col pt-1">
              <div className="text-meta tracking-wide text-muted-foreground uppercase">{name}</div>
              <h1 className={cn(DOC_H1, 'mt-1 mb-0')}>{dateLabel}</h1>
              <div className="mt-2 text-ui text-muted-foreground">
                {namedSections > 0
                  ? t('magazine.issueCount', { count: contents.articleCount, sections: namedSections })
                  : t('magazine.issueCountPlain', { count: contents.articleCount })}
              </div>
              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <Button size="sm" onClick={() => onOpen()}>{t('magazine.startReading')}</Button>
                {lastRead && (
                  <Button size="sm" variant="outline" className="max-w-[320px]" onClick={() => onOpen(lastRead.href)}>
                    <span className="truncate">{t('magazine.continueReading', { title: lastRead.title })}</span>
                  </Button>
                )}
              </div>
            </div>
          </header>

          {contents.sections.map((section, si) => (
            <IssueSectionBlock key={`${si}-${section.title}`} section={section} onOpen={onOpen} />
          ))}
        </div>
      </div>
    </div>
  );
}
