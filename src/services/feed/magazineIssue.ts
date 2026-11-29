/**
 * feed/magazineIssue.ts — 外刊一期的「本期目录」：从这一期的 epub 里取出栏目、每篇的标题 / 导语 / 署名 / 配图。
 *
 * 外刊 epub 的目录正好是两层：期 →（栏目 → 文章）。有的最外面还包一层期名（纽约客、经济学人都是），剥掉。
 * 每篇文章读它那一章的开头：
 *   - 导语：紧跟标题（与目录里的文章名对上的那一段）的下一段；对不上就取第一段像样的正文；
 *   - 署名：By 开头的短段；
 *   - 配图：这一章的第一张图，从 epub 里取成 blob 地址（dispose 时一并释放）。
 * 不联网，只读本地这份 epub。
 */
import ePub from 'epubjs';
import type { ParseSource } from '@/services/parsers/base';
import type { TocItem } from '@/types/book';

export interface IssueArticle {
  title: string;
  /** epub 内的位置，交给阅读器从这里开始 */
  href: string;
  dek: string | null;
  byline: string | null;
  image: string | null;
}

export interface IssueSection {
  title: string;
  articles: IssueArticle[];
}

export interface IssueContents {
  sections: IssueSection[];
  articleCount: number;
  /** 释放 epub 与配图的 blob 地址 */
  dispose: () => void;
}

const DEK_MAX = 180;
const BLOCKS = 'p,h1,h2,h3,h4,h5,h6,div,li,blockquote';

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** 比较标题用：去掉引号、标点与大小写差异 */
function norm(text: string): string {
  return clean(text).toLowerCase().replace(/[‘’“”"'’‘“”.,:;!?—–-]/g, '');
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

/** 目录 → 栏目分组：剥掉只有一个的期名外壳；顶层就是文章的，归到一个不带名字的组 */
export function groupIssueToc(toc: TocItem[]): Array<{ title: string; articles: TocItem[] }> {
  let top = toc;
  while (top.length === 1 && top[0].subitems.length > 0) top = top[0].subitems;
  const groups: Array<{ title: string; articles: TocItem[] }> = [];
  let loose: { title: string; articles: TocItem[] } | null = null;
  for (const node of top) {
    if (node.subitems.length > 0) {
      loose = null;
      groups.push({ title: clean(node.label), articles: node.subitems });
    } else {
      if (!loose) {
        loose = { title: '', articles: [] };
        groups.push(loose);
      }
      loose.articles.push(node);
    }
  }
  return groups;
}

/** 一章开头里取导语、署名、配图地址（配图是 epub 内的绝对路径，还没转成 blob） */
export function extractArticleSummary(doc: Document, title: string): { dek: string | null; byline: string | null; imagePath: string | null } {
  const body = doc.body ?? doc.documentElement;
  const blocks = Array.from(body.querySelectorAll(BLOCKS))
    .filter(el => !el.querySelector(BLOCKS))
    .map(el => clean(el.textContent))
    .filter(Boolean);
  const want = norm(title);
  const titleAt = want ? blocks.findIndex(t => norm(t) === want || (want.length > 12 && norm(t).startsWith(want.slice(0, 24)))) : -1;
  const byline = blocks.find(t => /^By\s/.test(t) && t.length < 160)?.replace(/^By\s+/, '') ?? null;

  const isDek = (t: string) => t.length >= 20 && !/^By\s/.test(t) && !/^You[’']re reading/.test(t);
  let dek: string | null = null;
  if (titleAt >= 0) {
    const next = blocks[titleAt + 1];
    if (next && isDek(next) && next.length <= 300) dek = next;
  }
  if (!dek) dek = blocks.find((t, i) => i !== titleAt && isDek(t) && t.length > 60) ?? null;

  const img = body.querySelector('img[src], image');
  const imagePath = img?.getAttribute('src') ?? img?.getAttribute('xlink:href') ?? img?.getAttribute('href') ?? null;
  return { dek: dek ? truncate(dek, DEK_MAX) : null, byline, imagePath };
}

function resolvePath(base: string, rel: string): string {
  try {
    return new URL(rel, `https://epub.local${base.startsWith('/') ? '' : '/'}${base}`).pathname;
  } catch {
    return rel;
  }
}

async function toBuffer(source: ParseSource): Promise<ArrayBuffer> {
  if (source.type === 'file') return source.file.arrayBuffer();
  const { readFile } = await import('@/platform');
  const bytes = await readFile(source.path);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function loadIssueContents(source: ParseSource, toc: TocItem[]): Promise<IssueContents> {
  const book: any = ePub(await toBuffer(source));
  await book.ready;
  await book.loaded.spine;
  const sections: IssueSection[] = [];
  let articleCount = 0;

  for (const group of groupIssueToc(toc)) {
    const articles: IssueArticle[] = [];
    for (const node of group.articles) {
      const title = clean(node.label);
      const article: IssueArticle = { title, href: node.href, dek: null, byline: null, image: null };
      try {
        const section = book.spine.get(node.href.split('#')[0]);
        if (section) {
          await section.load(book.load.bind(book));
          const doc = section.document as Document | null;
          if (doc) {
            const summary = extractArticleSummary(doc, title);
            article.dek = summary.dek;
            article.byline = summary.byline;
            if (summary.imagePath) {
              article.image = await book.archive.createUrl(resolvePath(section.url, summary.imagePath), { base64: false }).catch(() => null);
            }
          }
          section.unload();
        }
      } catch {
        // 这一篇读不出来就只给标题
      }
      articles.push(article);
    }
    if (articles.length) {
      sections.push({ title: group.title, articles });
      articleCount += articles.length;
    }
  }

  return { sections, articleCount, dispose: () => { try { book.destroy(); } catch { /* 已释放 */ } } };
}
