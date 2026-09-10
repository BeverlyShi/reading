/**
 * feed/opml.ts — 订阅清单的搬进搬出，包 feedsmith 的 parseOpml / generateOpml。
 *
 * OPML 允许把源分组（outline 里套 outline），本产品的左栏没有分组树（PRD §二非目标），
 * 所以导入时把树**拍平**：只要带 xmlUrl 的节点都算一个源，分组名丢掉。导出反过来一律平铺。
 */
import { generateOpml, parseOpml } from 'feedsmith';
import type { Feed } from './types';

/** OPML 里的一个源；与 feeds 表的最小交集，剩下的字段（频率、开关）由添加流程给默认值。 */
export interface OpmlFeed {
  title: string;
  url: string;
  siteUrl?: string;
}

type OpmlOutline = {
  text?: string;
  title?: string;
  xmlUrl?: string;
  htmlUrl?: string;
  outlines?: OpmlOutline[];
};

function flatten(outlines: OpmlOutline[] | undefined, out: OpmlFeed[]): void {
  for (const outline of outlines ?? []) {
    const url = outline.xmlUrl?.trim();
    if (url) {
      out.push({
        // text 是 OPML 规范里的必填显示名，title 是可选别名；都没有就先用地址顶着，
        // 首次拉取成功后会被 feed 自报的标题覆盖。
        title: outline.text?.trim() || outline.title?.trim() || url,
        url,
        ...(outline.htmlUrl?.trim() ? { siteUrl: outline.htmlUrl.trim() } : {}),
      });
    }
    flatten(outline.outlines, out);
  }
}

/** 畸形 OPML 由 feedsmith 抛错，调用方接住转文案。 */
export function importOpml(text: string): OpmlFeed[] {
  const doc = parseOpml(text);
  const feeds: OpmlFeed[] = [];
  flatten(doc.body?.outlines, feeds);
  return feeds;
}

export function exportOpml(feeds: Array<Pick<Feed, 'title' | 'url' | 'siteUrl'>>): string {
  // 一条源都没有时 feedsmith 拒绝生成（它认为空文档不是合法 OPML），但「一个源都还没加就点导出」
  // 是用户按得到的按钮，不该抛错——手写一份空壳，与它的输出同形。
  if (!feeds.length) {
    return '<?xml version="1.0" encoding="utf-8"?>\n<opml version="2.0">\n  <head>\n    <title>闻记订阅源</title>\n  </head>\n  <body/>\n</opml>\n';
  }

  return generateOpml({
    head: { title: '闻记订阅源', dateCreated: new Date() },
    body: {
      outlines: feeds.map(feed => ({
        text: feed.title,
        type: 'rss',
        xmlUrl: feed.url,
        ...(feed.siteUrl ? { htmlUrl: feed.siteUrl } : {}),
      })),
    },
  });
}
