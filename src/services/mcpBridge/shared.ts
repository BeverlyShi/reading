/**
 * mcpBridge/shared.ts — 订阅 / 主题页面 / 资料与导入三份依赖共用的 wiki 小工具。
 * 从 mcpBridgeService.ts 原样搬出（2026-12 拆分，行为不变）。
 */

import { McpToolError } from '@reading/core/tools';

/** wiki 根：主题与页面都落在它下面，没设根就写不了（也读不了） */
export async function wikiRoot(): Promise<string> {
  const root = (await import('../../stores/wikiStore')).useWikiStore.getState().root;
  // i18n-exception: 返回给 Claude 的 MCP 结果
  if (!root) throw new McpToolError('还没有设置知识库目录，请用户先在 app 里选一个 wiki 根目录。');
  return root;
}

/** 结构性改动（新建 / 改名 / 删除主题与页面）之后刷一遍文件树与全库索引，同 app 内那几个入口 */
export async function refreshWiki(): Promise<void> {
  await (await import('../../stores/wikiStore')).useWikiStore.getState().refreshTree();
  await (await import('../../stores/wikiIndexStore')).useWikiIndexStore.getState().refresh();
}

/**
 * 改完一页：索引立刻跟上（回执就是拿它答话的），再告诉正开着这一页的编辑器磁盘变了。
 * 后者是撞写防护的触发点——用户手上没有未保存的改动就自动重载，有就出提示让他选一边。
 */
export async function noteWikiWrite(root: string, rel: string): Promise<void> {
  await (await import('../../stores/wikiIndexStore')).refreshWikiPageNow(root, rel);
  (await import('../../stores/wikiStore')).useWikiStore.getState().noteExternalWrite(rel);
}

/** wiki 索引（空着先重建一次，同 listWikiPages 的理由） */
export async function wikiIndexNow() {
  const { useWikiIndexStore } = await import('../../stores/wikiIndexStore');
  if (useWikiIndexStore.getState().index.byRel.size === 0) {
    await useWikiIndexStore.getState().refresh();
  }
  return useWikiIndexStore.getState().index;
}

/** 一份资料的文件在盘上的绝对路径（同阅读器的取法）；书不在了返回 null */
export async function bookFilePath(bookId: string): Promise<string | null> {
  const book = (await (await import('../bookService')).getAllBooks()).find(item => item.id === bookId);
  if (!book) return null;
  const root = (await import('../../stores/wikiStore')).useWikiStore.getState().root;
  return (await import('../sources/bookFolders')).resolveBookPath(book, root) || null;
}
