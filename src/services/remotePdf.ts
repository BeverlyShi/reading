/**
 * remotePdf.ts — 网址导入 PDF 的识别与元数据。
 *
 * 网址导入原先一律当网页解析，PDF 二进制被 Readability 当正文存下、打开满屏乱码。这里提供
 * 分流要用的判断：哪些网址按形态就该当 PDF（arxiv、.pdf 结尾），以及 arxiv 论文的真实标题作者
 * （arxiv 的 PDF 元数据里往往没有标题，直接用会落成一串编号）。
 */

import { appFetch } from './httpClient';

/** ArticleParser 抓到的响应其实是 PDF：调用方据此改走远程 PDF 导入 */
export class RemotePdfError extends Error {
  constructor(public url: string) {
    super('REMOTE_PDF');
    this.name = 'RemotePdfError';
  }
}

// 新格式 2312.08935 / 2312.08935v2；老格式 cs/0112017、math.GT/0309136
const ARXIV_ID = String.raw`(\d{4}\.\d{4,5}(?:v\d+)?|[a-z\-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)`;
const ARXIV_PATH = new RegExp(`^/(abs|pdf)/${ARXIV_ID}(?:\\.pdf)?/?$`, 'i');

function parseUrl(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isArxivHost(host: string): boolean {
  return host === 'arxiv.org' || host === 'www.arxiv.org' || host === 'export.arxiv.org';
}

/** 从 arxiv 的 abs/pdf 网址取出论文编号；不是 arxiv 论文页返回 null */
export function arxivIdOf(url: string): string | null {
  const u = parseUrl(url);
  if (!u || !isArxivHost(u.hostname.toLowerCase())) return null;
  return u.pathname.match(ARXIV_PATH)?.[2] ?? null;
}

/** arxiv 的 abs/pdf 网址统一成 https://arxiv.org/pdf/<id>（不带 .pdf）；其他网址原样返回 */
export function normalizeArxivUrl(url: string): string {
  const id = arxivIdOf(url);
  return id ? `https://arxiv.org/pdf/${id}` : url;
}

/** 按网址形态就能认定是 PDF：arxiv 论文，或路径以 .pdf 结尾（不看 query） */
export function looksLikePdfUrl(url: string): boolean {
  if (arxivIdOf(url)) return true;
  const u = parseUrl(url);
  return !!u && /\.pdf$/i.test(u.pathname);
}

export interface ArxivMeta {
  title: string;
  author: string;
}

/** 查 arxiv 官方接口拿标题与作者；任何失败返回 null——元数据只是锦上添花，不能拖垮导入 */
export async function fetchArxivMeta(id: string): Promise<ArxivMeta | null> {
  try {
    const res = await appFetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`, {
      method: 'GET',
    });
    if (!res.ok) return null;
    const doc = new DOMParser().parseFromString(await res.text(), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) return null;
    const entry = doc.getElementsByTagName('entry')[0];
    if (!entry) return null;
    const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    const title = squash(Array.from(entry.children).find(el => el.localName === 'title')?.textContent);
    // arxiv 查不到的编号也会回一条 entry，标题是 Error
    if (!title || title === 'Error') return null;
    const author = Array.from(entry.getElementsByTagName('author'))
      .map(a => squash(a.getElementsByTagName('name')[0]?.textContent))
      .filter(Boolean)
      .join(', ');
    return { title, author };
  } catch {
    return null;
  }
}
