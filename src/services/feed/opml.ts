/**
 * feed/opml.ts — 订阅清单的搬进搬出，包 feedsmith 的 parseOpml / generateOpml。
 *
 * OPML 的分组 outline（没有 xmlUrl、底下还套着 outline）对应侧栏的订阅文件夹。文件夹只有一层，
 * 所以导入时：带 xmlUrl 的节点都算一个源，它落在**最外层**分组的名字下（嵌套多层时里层分组名丢掉）；
 * 顶层直接的源没有分组，进未归类。导出反过来：有文件夹的源装进以文件夹名为 text 的分组 outline，
 * 未归类的平铺在顶层。
 */
import { generateOpml, parseOpml } from 'feedsmith';
import type { Feed, FeedFolder } from './types';

/** OPML 里的一个源；与 feeds 表的最小交集，剩下的字段（频率、开关）由添加流程给默认值。 */
export interface OpmlFeed {
  title: string;
  url: string;
  siteUrl?: string;
  /** 所在分组（最外层）的显示名；缺省 = 顶层直接的源，进未归类。 */
  folder?: string;
}

type OpmlOutline = {
  text?: string;
  title?: string;
  xmlUrl?: string;
  htmlUrl?: string;
  outlines?: OpmlOutline[];
};

// text 是 OPML 规范里的必填显示名，title 是可选别名。
function displayName(outline: OpmlOutline): string {
  return outline.text?.trim() || outline.title?.trim() || '';
}

/** folder = 外层已经认下的分组名；一旦有了就一路往下传，里层分组不再覆盖（文件夹只有一层）。 */
function flatten(outlines: OpmlOutline[] | undefined, out: OpmlFeed[], folder?: string): void {
  for (const outline of outlines ?? []) {
    const url = outline.xmlUrl?.trim();
    if (url) {
      out.push({
        // 显示名都没有就先用地址顶着，首次拉取成功后会被 feed 自报的标题覆盖。
        title: displayName(outline) || url,
        url,
        ...(outline.htmlUrl?.trim() ? { siteUrl: outline.htmlUrl.trim() } : {}),
        ...(folder ? { folder } : {}),
      });
      flatten(outline.outlines, out, folder);
      continue;
    }
    // 分组节点：没名字的分组不成文件夹，底下的源接着找更里层的名字（还没有就进未归类）
    flatten(outline.outlines, out, folder ?? (displayName(outline) || undefined));
  }
}

/** 畸形 OPML 由 feedsmith 抛错，调用方接住转文案。 */
export function importOpml(text: string): OpmlFeed[] {
  const doc = parseOpml(text);
  const feeds: OpmlFeed[] = [];
  flatten(doc.body?.outlines, feeds);
  return feeds;
}

type ExportFeed = Pick<Feed, 'title' | 'url' | 'siteUrl'> & { folderId?: string | null };

function toOutline(feed: ExportFeed) {
  return {
    text: feed.title,
    type: 'rss',
    xmlUrl: feed.url,
    ...(feed.siteUrl ? { htmlUrl: feed.siteUrl } : {}),
  };
}

/**
 * 文件夹按 folders 的顺序成组、排在前面（与侧栏一致），未归类的源平铺在后面。
 * 空文件夹不导出——没有源的分组导入回来也认不出是文件夹；folderId 指向不存在的文件夹按未归类算。
 */
export function exportOpml(feeds: ExportFeed[], folders: Array<Pick<FeedFolder, 'id' | 'name'>>): string {
  // 一条源都没有时 feedsmith 拒绝生成（它认为空文档不是合法 OPML），但「一个源都还没加就点导出」
  // 是用户按得到的按钮，不该抛错——手写一份空壳，与它的输出同形。
  if (!feeds.length) {
    return '<?xml version="1.0" encoding="utf-8"?>\n<opml version="2.0">\n  <head>\n    <title>闻记订阅源</title>\n  </head>\n  <body/>\n</opml>\n'; // i18n-exception: 导出 OPML 文件里的标题，写进文件的数据
  }

  const folderIds = new Set(folders.map(folder => folder.id));
  const grouped = folders
    .map(folder => ({
      text: folder.name,
      outlines: feeds.filter(feed => feed.folderId === folder.id).map(toOutline),
    }))
    .filter(group => group.outlines.length > 0);
  const loose = feeds.filter(feed => !feed.folderId || !folderIds.has(feed.folderId));

  return generateOpml({
    head: { title: '闻记订阅源', dateCreated: new Date() }, // i18n-exception: 导出 OPML 文件里的标题，写进文件的数据
    body: {
      outlines: [...grouped, ...loose.map(toOutline)],
    },
  });
}
