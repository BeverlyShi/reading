/**
 * 内容版本 2：概念页 / 实体页取消（2026-12），存量页改成普通页面。原界面实现：src/services/topics/retireKnowledgePages.ts。
 *
 * 新布局主题文件夹里页头写着 `type: concept` / `type: entity` 的总结：删掉那行 type；页头还留着 `book_ids` 的，
 * 把正文还没引到的书写成正文开头一行书引用（`[[book:A]] [[book:B]]`），删掉 `book_ids` 行。页头其余字段与正文逐字节保留。
 * wiki 根的 CLAUDE.md 一并去掉概念 / 实体的规则（withoutKnowledgeRules，用户改过的只换还在的句子）。
 *
 * 前提：根已经是主题即文件夹布局。老布局的根不动（迁新布局时要拿 CLAUDE.md 和老版规范逐字比对），停在这一版之前，
 * 用户整理完布局后下次启动再跑。
 */
import { withoutKnowledgeRules } from '../../wiki/seed.js';
import {
  bookReferencesLine,
  dropFrontmatterKey,
  extractLinks,
  pageMeta,
  referencedBookIds,
  splitFrontmatter,
  splitHead,
} from './pageText.js';
import { isRetiredPageType } from './scan.js';
import type { ContentMigration } from './types.js';

function withBookReferences(text: string, bookIds: string[]): string {
  const referenced = new Set(referencedBookIds(extractLinks(splitFrontmatter(text).body ?? '')));
  const line = bookReferencesLine(bookIds.filter((id) => !referenced.has(id)));
  if (!line) return text;
  const { head, body } = splitHead(text);
  const rest = body.replace(/^(?:[ \t]*\r?\n)+/, '');
  return `${head}${head ? '\n' : ''}${line}\n${rest ? `\n${rest}` : ''}`;
}

/** 一页改写后的全文（bookIds 取自盘上那版，审查快照用同一份） */
export function retiredPageContent(text: string, bookIds: string[]): string {
  let next = isRetiredPageType(pageMeta(text).type) ? dropFrontmatterKey(text, 'type') : text;
  if (bookIds.length > 0) next = withBookReferences(dropFrontmatterKey(next, 'book_ids'), bookIds);
  return next;
}

export const retireKnowledgeMigration: ContentMigration = {
  version: 2,
  id: 'retire-knowledge-pages',
  commitMessage: 'wiki: 概念页、实体页改成普通页面（迁移）', // i18n-exception: git 提交信息是数据不是界面
  ready: (ctx) => ctx.isLayoutV2(),
  async run(ctx) {
    const claude = await ctx.readFile('CLAUDE.md');
    const rules = claude === null ? null : withoutKnowledgeRules(claude);
    if (rules !== null) await ctx.writeFile('CLAUDE.md', rules);

    const scan = await ctx.scan();
    const pending = [...scan.pages.values()]
      .filter((p) => p.type === 'output' && p.retiredType)
      .sort((a, b) => a.rel.localeCompare(b.rel));
    for (const page of pending) {
      let bookIds: string[] | null = null;
      await ctx.rewrite(page.rel, (text) => {
        // 第一次调用是盘上那版：书单从它取，快照改写沿用
        bookIds ??= pageMeta(text).bookIds;
        return retiredPageContent(text, bookIds);
      });
    }
  },
};
