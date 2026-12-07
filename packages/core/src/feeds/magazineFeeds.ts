/**
 * feed/magazineFeeds.ts — 外刊书籍订阅：把开源仓库 hehonghui/awesome-english-ebooks 里的杂志当订阅源。
 *
 * 这个仓库每期杂志一个文件夹（`01_economist/te_2026.11.28/`、`02_new_yorker/2026.11.30/`…），
 * 里面放这一期的 epub / mobi / pdf。没有 RSS，订阅地址就存杂志文件夹在 GitHub 上的网页地址，
 * 拉取时由 fetchFeedDocument 改调 GitHub 的 git trees 接口（一次拿到整棵文件树），
 * 一期文件夹拼成一条 ParsedItem：
 *   - guid  = `magazine:<这一期的文件夹路径>`，同一期永远是同一条，去重交给 insertItemsIgnore；
 *   - title = 「刊名 日期」，日期取文件夹名（期号日期）；
 *   - link  = 这一期 epub 的 raw 下载地址（没有 epub 才用 PDF，mobi 不用）——点开时下到本地用阅读器打开，
 *             收录时同一个文件导入成一本书；
 *   - summary = 「EPUB · 5.7 MB」，列表上一眼看出是整本；
 *   - publishedAt = 期号日期（不晚于现在：纽约客的期号日期比发布早两天，免得排到未来）。
 *
 * 文件夹下面按年归档的旧刊（`01_economist/2025/te_2025.01.04/`）也认；仓库会删掉很老的期，
 * 删掉的那些已入库的条目不受影响，只是点开下载会失败。
 */
import type { ParsedFeed, ParsedItem } from './types.js';

export const MAGAZINE_REPO = 'hehonghui/awesome-english-ebooks';
const BRANCH = 'master';

/** 一次拿整棵文件树：四本杂志共用一个接口，GitHub 支持 ETag，没变时回 304 不算限额 */
export const MAGAZINE_TREE_API = `https://api.github.com/repos/${MAGAZINE_REPO}/git/trees/${BRANCH}?recursive=1`;

/** 已知杂志的刊名（条目标题用）；新加的文件夹没登记就用文件夹名 */
const MAGAZINE_NAMES: Record<string, string> = {
  '01_economist': 'The Economist',
  '02_new_yorker': 'The New Yorker',
  '04_atlantic': 'The Atlantic',
  '05_wired': 'WIRED',
};

const FEED_URL = new RegExp(
  `^https?://(?:www\\.)?github\\.com/${MAGAZINE_REPO.replace('/', '\\/')}/tree/[^/]+/([A-Za-z0-9_.-]+)/?$`,
  'i',
);

/** 外刊订阅地址 → 杂志文件夹名（`01_economist`）；不是就 null */
export function magazineDirOf(feedUrl: string): string | null {
  const m = FEED_URL.exec(feedUrl.trim());
  return m ? m[1] : null;
}

export function isMagazineFeedUrl(feedUrl: string): boolean {
  return magazineDirOf(feedUrl) != null;
}

/** 杂志文件夹 → 订阅地址（库里存的那个） */
export function magazineFeedUrl(dir: string): string {
  return `https://github.com/${MAGAZINE_REPO}/tree/${BRANCH}/${dir}`;
}

/** 杂志文件夹的刊名 */
export function magazineName(dir: string): string {
  return MAGAZINE_NAMES[dir] ?? dir;
}

function rawUrl(path: string): string {
  return `https://raw.githubusercontent.com/${MAGAZINE_REPO}/${BRANCH}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** 这一条是外刊的一期吗：看条目链接是不是这个仓库里的 epub / PDF 文件 */
export function magazineIssueFormat(link: string | null | undefined): 'epub' | 'pdf' | null {
  if (!link) return null;
  const prefix = `https://raw.githubusercontent.com/${MAGAZINE_REPO}/`;
  if (!link.startsWith(prefix)) return null;
  const m = /\.(epub|pdf)$/i.exec(link);
  return m ? (m[1].toLowerCase() as 'epub' | 'pdf') : null;
}

/**
 * 库里这本是不是收录进来的外刊一期（epub）：在主题里打开时也用杂志模式。
 * 收录时来源记的是这一期的下载地址；更早收录、还没记来源的，认书名是「登记过的刊名 yyyy.mm.dd」。
 */
export function isMagazineIssueBook(book: { format: string; sourceUrl?: string; title: string }): boolean {
  if (book.format !== 'epub') return false;
  if (book.sourceUrl) return magazineIssueFormat(book.sourceUrl) === 'epub';
  const m = /^(.+?)\s+\d{4}\.\d{2}\.\d{2}$/.exec(book.title.trim());
  return !!m && Object.values(MAGAZINE_NAMES).includes(m[1]);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface TreeEntry {
  path?: string;
  type?: string;
  size?: number;
}

/** 一期文件夹：`<dir>/[YYYY/]<te_>YYYY.MM.DD/<文件>.<epub|pdf>` */
const ISSUE_FILE = /^(.+\/(?:te_)?(\d{4})\.(\d{2})\.(\d{2}))\/[^/]+\.(epub|pdf)$/i;

/**
 * git trees 接口的结果 → 这本杂志的各期。
 * `now` 只用来把期号日期压到不晚于现在（测试传定值）。
 */
export function parseMagazineTree(json: unknown, dir: string, now: number = Date.now()): ParsedFeed {
  const tree = (json as { tree?: TreeEntry[] } | null)?.tree;
  if (!Array.isArray(tree)) throw new Error('Unexpected GitHub response');
  const name = magazineName(dir);
  const issues = new Map<string, { date: [number, number, number]; epub?: TreeEntry; pdf?: TreeEntry }>();
  for (const entry of tree) {
    if (entry.type !== 'blob' || !entry.path?.startsWith(`${dir}/`)) continue;
    const m = ISSUE_FILE.exec(entry.path);
    if (!m) continue;
    const [, folder, y, mo, d, ext] = m;
    const issue = issues.get(folder) ?? { date: [Number(y), Number(mo), Number(d)] as [number, number, number] };
    issue[ext.toLowerCase() as 'epub' | 'pdf'] = entry;
    issues.set(folder, issue);
  }
  const items: ParsedItem[] = [];
  for (const [folder, issue] of issues) {
    const file = issue.epub ?? issue.pdf;
    if (!file?.path) continue;
    const [y, mo, d] = issue.date;
    const label = `${y}.${String(mo).padStart(2, '0')}.${String(d).padStart(2, '0')}`;
    const format = issue.epub ? 'EPUB' : 'PDF';
    items.push({
      guid: `magazine:${folder}`,
      title: `${name} ${label}`,
      link: rawUrl(file.path),
      summary: file.size ? `${format} · ${formatBytes(file.size)}` : format,
      contentHtml: null,
      publishedAt: Math.min(Date.UTC(y, mo - 1, d), now),
    });
  }
  items.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0));
  return { title: name, siteUrl: magazineFeedUrl(dir), items };
}
