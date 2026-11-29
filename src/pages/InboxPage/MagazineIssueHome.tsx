/**
 * MagazineIssueHome — 外刊一期的「本期目录」首页：点开一期先到这里，不直接进第一页。
 *
 * 上面是刊头：封面、刊名、期号日期、篇数，「从头读」（看过某篇后多一个「接着读」）；
 * 下面按栏目分组列文章：衬线标题、两行导语、署名，有配图的右边带一张小图。点哪篇就从那篇进阅读器。
 * 右上角的收录按钮与阅读器里同一只（调用方经 cornerTools 传进来）。
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { IssueContents } from '@/services/feed/magazineIssue';

const SERIF = "Charter, 'Iowan Old Style', Georgia, 'Songti SC', serif";

/** 条目标题「The New Yorker 2026.11.30」→ 刊名 + 期号日期 */
export function splitIssueTitle(title: string): { name: string; date: Date | null } {
  const m = /^(.*?)\s*(\d{4})\.(\d{2})\.(\d{2})$/.exec(title.trim());
  if (!m) return { name: title, date: null };
  return { name: m[1], date: new Date(Number(m[2]), Number(m[3]) - 1, Number(m[4])) };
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
        <div className="mx-auto w-full max-w-[720px]">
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
              <h1 className="mt-1 text-[24px] leading-tight font-semibold">{dateLabel}</h1>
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
            <section key={`${si}-${section.title}`} className="pt-6" aria-label={section.title || undefined}>
              {section.title && (
                <h2 className="mb-1 flex items-baseline gap-2 text-meta font-semibold tracking-wide text-[#b3261e] uppercase">
                  {section.title}
                  <span className="font-normal text-fg-4 normal-case">{section.articles.length}</span>
                </h2>
              )}
              <ul>
                {section.articles.map((article, ai) => (
                  <li key={`${ai}-${article.href}`} className="border-b border-border/70 last:border-b-0">
                    <button
                      type="button"
                      className="group flex w-full cursor-pointer gap-4 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
                      onClick={() => onOpen(article.href)}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] leading-snug font-semibold group-hover:underline" style={{ fontFamily: SERIF }}>
                          {article.title}
                        </div>
                        {article.dek && <p className="mt-1 line-clamp-2 text-ui leading-relaxed text-fg-2">{article.dek}</p>}
                        {article.byline && <div className="mt-1.5 truncate text-meta text-fg-4">{article.byline}</div>}
                      </div>
                      {article.image && (
                        <img src={article.image} alt="" loading="lazy" className="h-[72px] w-[104px] shrink-0 rounded-md bg-muted object-cover" />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
