/**
 * tools/readExcerpts.ts — read_excerpts 的工具语义层（从 mcpBridgeService.ts 搬）。
 *
 * 这里绕不开一件对外不可见的事：**id 名字空间翻译**。对外的入参沿用书架的说法
 * （book_id = 书），而画布数据一律挂在 projects 上（一本书的卡片挂在这本书自己的项目下，
 * 见 ensureBookProject）。所以取画布之前先把 book 翻成 project，翻不到就如实说明——
 * 直接拿 book_id 当 scope 查只会一路查回空画布，而库里明明有数据。
 */

import { clip, isoTime, requiredArg } from './args.js';
import type { McpCardDoc, McpProjectRef, McpToolDeps } from './types.js';

/** 一本书单次返回的卡片上限 */
const EXCERPT_CARDS_MAX = 50;

/**
 * 书 id → 画布项目：书架点开一本书走 ensureBookProject——「无主题 + 成员只有这一本」的
 * 单成员项目就是这本书自己的画布，卡片全挂在那儿。没有单成员项目时退一步取任一把这本书
 * 收作成员的项目（书被拉进多书研究项目的情形）。只查不建。
 */
export function resolveBookProject(projects: McpProjectRef[], bookId: string): McpProjectRef | null {
  const owning = projects.filter(project => project.sourceBookIds.includes(bookId));
  return owning.find(project => project.sourceTopicId === null && project.sourceBookIds.length === 1)
    ?? owning[0]
    ?? null;
}

/**
 * TipTap 文档 JSON → 纯文本：只取 text 叶子，块级节点之间补换行。
 * 卡片正文的结构属于编辑器（cardDocs 那一层也只搬运不解析），这里做的是**展示级**摊平：
 * Claude 要读的是用户写下的字，不是 doc/paragraph 那套嵌套。
 */
export function docPlainText(docJson: string): string {
  let doc: unknown;
  try {
    doc = JSON.parse(docJson);
  } catch {
    return '';
  }
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.text === 'string') parts.push(record.text);
    const content = record.content;
    if (Array.isArray(content)) {
      content.forEach(walk);
      // 块级节点收尾补一个换行，段与段之间才不会粘成一行
      if (typeof record.type === 'string' && record.type !== 'doc') parts.push('\n');
    }
  };
  walk(doc);
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 读某本书的摘录：这本书画布上的写作卡片（标题 + 正文）。
 * 卡片挂在这本书自己的项目镜头下（见 ensureBookProject），book 锚那侧只有少量早期卡，
 * 两边都读、按 id 去重合并，一条都不丢。
 */
export async function readExcerpts(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const bookId = requiredArg(args, 'book_id', 'bookId');
  const project = resolveBookProject(await deps.listProjects(), bookId);
  const [bookCards, projectCards] = await Promise.all([
    deps.loadCardDocs({ kind: 'book', id: bookId }),
    project ? deps.loadCardDocs({ kind: 'project', id: project.id }) : Promise.resolve([]),
  ]);
  const merged = new Map<string, McpCardDoc>();
  for (const card of [...projectCards, ...bookCards]) {
    if (!merged.has(card.id)) merged.set(card.id, card);
  }
  const all = [...merged.values()];
  const scope = project ? { project_id: project.id, project_name: project.name } : {};
  if (all.length === 0) {
    return {
      book_id: bookId,
      ...scope,
      cards: [],
      note: '这本书还没有写作卡片（在 app 里打开它的画布、写下内容之后才有东西可读）。',
    };
  }

  const cards = all.slice(0, EXCERPT_CARDS_MAX).map(card => ({
    id: card.id,
    title: card.title.trim() || '（未命名）',
    text: clip(docPlainText(card.docJson)),
    ...(isoTime(card.updatedAt) ? { updated_at: isoTime(card.updatedAt) } : {}),
  }));

  return {
    book_id: bookId,
    ...scope,
    total_cards: all.length,
    ...(all.length > EXCERPT_CARDS_MAX ? { truncated: true } : {}),
    cards,
  };
}
