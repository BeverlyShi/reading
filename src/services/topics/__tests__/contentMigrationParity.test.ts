// @vitest-environment node
/**
 * 内容迁移搬进服务（架构任务 10）的对照测试：服务里的移植版（@reading/core/service/migrations）
 * 与界面这份原实现，在同一批样本上结果逐字节一致——页面认定、页面关系迁移、概念页退役。
 * 界面这份在任务 10 第二步删掉后，这个文件一起删。
 */
import { describe, expect, it } from 'vitest';
import i18n from '@/i18n';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { buildNameIndex, resolveName } from '@/services/wiki/pageView';
import { parsePage } from '@/services/wiki/frontmatter';
import { migratedRelationsContent } from '../migratePageRelations';
import { retiredPageContent } from '../retireKnowledgePages';
import { migratedRelationsContent as coreRelations } from '@reading/core/service/migrations/relations';
import { retiredPageContent as coreRetired } from '@reading/core/service/migrations/retireKnowledge';
import { pageMeta } from '@reading/core/service/migrations/pageText';
import {
  buildNameIndex as coreNameIndex, candidatePageRels, classifyPage, resolveName as coreResolve,
} from '@reading/core/service/migrations/scan';

const topicDoc = (head: string, content: unknown[] = [{ type: 'paragraph' }]) =>
  JSON.stringify({ format: 'reading-topic', version: 1, head, doc: { type: 'doc', content } }, null, 2) + '\n';

/** 新老布局混在一起的样本库：各种页头写法、CRLF、BOM、注释、原生主题、快照、替身、摘录 */
const FILES: Record<string, string> = {
  'CLAUDE.md': '# rules\n',
  '机器学习/主题.md': topicDoc('---\nstatus: 未解答\nrelations:\n  related:\n    - "[[深度学习]]"\n    - "[[梯度下降|GD]]"\n---\n'),
  '深度学习/主题.md': topicDoc('---\nstatus: 已回答\n---\n', [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }]),
  '机器学习/梯度下降.md': '---\ntype: concept\nbook_ids:\n  - b1\n  - b2\n---\n\n# 梯度下降\n见 [[book:b1]]。\n',
  '机器学习/实体.md': '﻿---\r\ntype: Entity # 老写法\r\nbook_ids: [b3]\r\n---\r\n实体正文\r\n',
  '机器学习/反向传播.md': '---\nrelations:\n  parent:\n    - "[[机器学习]]"\n    - "[[深度学习]]"\n  related: [梯度下降, "[[实体]]"]\n  depends_on: []\n---\n\n正文。\n\n\n',
  '机器学习/已写主题.md': '---\ntopic: "深度学习"\nrelations:\n  parent: [机器学习]\n  conflicts_with:\n    - X\n---\n正文\n',
  '机器学习/书 摘录.md': '---\nbook_id: b5\nrelations:\n  parent: [机器学习]\n---\n摘录\n',
  '机器学习/原文.md': '---\ntype: source\nbook_id: b9\n---\n原文\n',
  '机器学习/替身.md': '---\ntype: source-ref\nbook_id: b9\n---\n',
  '机器学习/子目录/深层.md': '---\ntype: concept\nrelations:\n  children: [反向传播]\n---\n深层\n',
  '待整理/笔记.md': '---\ntype: entity\n---\n',
  'questions/老问题.md': '---\nstatus: 部分回答\nrelations:\n  children:\n    - "[[老概念]]"\n---\n问题\n',
  'concepts/老概念.md': '---\nrelations:\n  parent:\n    - "[[老问题]]"\n  related:\n    - "[[不存在]]"\n---\n概念\n',
  '输出/综述.md': '---\nrelations:\n  parent: [不存在, 老问题]\n---\n',
  '输出/子/不算.md': '---\nrelations:\n  parent: [老问题]\n---\n',
  'sources/旧总结.md': '---\nbook_id: b1\nrelations:\n  parent: [老问题]\n---\n',
  'excerpts/老摘录.md': '---\nbook_id: b2\nrelations:\n  related: [老概念]\n---\n',
  '散页.md': '---\nrelations:\n  parent: [老问题]\n---\n',
};

const tree = Object.keys(FILES).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 }));

async function srcIndex() {
  return buildWikiIndex({ listTree: async () => tree, readFile: async rel => FILES[rel] });
}

function coreScan() {
  const { rels, topicDirs } = candidatePageRels(tree);
  return rels.flatMap(rel => {
    const page = classifyPage(rel, FILES[rel], topicDirs);
    return page ? [page] : [];
  });
}

describe('页面认定与名字解析', () => {
  it('哪些是页面、类型、退役 type、老 relations 与界面索引一致', async () => {
    const index = await srcIndex();
    const src = [...index.byRel.values()]
      .map(p => ({ rel: p.rel, type: p.type, title: p.title, retiredType: !!p.retiredType, legacyRelations: !!p.legacyRelations }))
      .sort((a, b) => a.rel.localeCompare(b.rel));
    const core = coreScan().sort((a, b) => a.rel.localeCompare(b.rel));
    expect(src.length).toBeGreaterThan(12);
    expect(core).toEqual(src);
  });

  it('按名字解析到同一页', async () => {
    const index = await srcIndex();
    const names = buildNameIndex(index);
    const cnames = coreNameIndex(coreScan());
    const queries = ['机器学习', '深度学习', '老问题', '老概念', '梯度下降', '不存在', '机器学习/梯度下降.md', 'concepts/老概念', '实体', '综述'];
    for (const type of ['question', 'output', 'excerpt'] as const) {
      for (const q of queries) expect(coreResolve(cnames, q, type)?.rel ?? null).toBe(resolveName(names, q, type)?.rel ?? null);
    }
  });
});

describe('迁移结果逐字节一致', () => {
  it.each(['zh', 'en'] as const)('页面关系（%s 界面）', async lang => {
    await i18n.changeLanguage(lang);
    try {
      const index = await srcIndex();
      const names = buildNameIndex(index);
      const cnames = coreNameIndex(coreScan());
      let changed = 0;
      for (const page of index.byRel.values()) {
        const text = FILES[page.rel];
        const isTopic = (name: string) => resolveName(names, name, page.type)?.type === 'question';
        const cIsTopic = (name: string) => coreResolve(cnames, name, page.type)?.type === 'question';
        const expected = migratedRelationsContent(text, page.type, isTopic);
        if (expected !== text) changed++;
        expect(coreRelations(text, page.type, cIsTopic, lang), page.rel).toBe(expected);
      }
      expect(changed).toBeGreaterThan(6);
      expect(migratedRelationsContent(FILES['输出/综述.md'], 'output', () => false)).toContain(lang === 'en' ? 'Related: ' : '相关：');
    } finally {
      await i18n.changeLanguage('zh');
    }
  });

  it('概念页退役', () => {
    expect(retiredPageContent(FILES['机器学习/梯度下降.md'], ['b1', 'b2'])).toContain('[[book:b2]]');
    for (const [rel, text] of Object.entries(FILES)) {
      if (rel.endsWith('/主题.md')) continue;
      const bookIds = parsePage(text).meta.bookIds;
      expect(pageMeta(text).bookIds, rel).toEqual(bookIds);
      expect(coreRetired(text, bookIds), rel).toBe(retiredPageContent(text, bookIds));
    }
  });
});
