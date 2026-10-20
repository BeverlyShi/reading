// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  dropFrontmatterKey, legacyRelations, parsePage, setPageTopic, setQuestionBookIds,
  setQuestionStatus, splitFrontmatter,
} from '../frontmatter';
import { excerptPageContent, knowledgePageContent } from '@/services/topics/createKnowledge';
import { outputFileContent } from '@/services/topics/createOutput';
import { questionTemplate } from '@/services/topics/createTopic';

const FULL = `---
status: 部分回答
created_at: 2026-08-30
merged_from:
  - 旧问题.md
  - 更旧的问题.md
book_id: bk-123
relations:
  parent:
    - 大问题.md
  children: []
  related: [概念A.md, 概念B.md]
  depends_on: []
  conflicts_with:
    - 反例.md
---

正文第一行。
`;

describe('parsePage — 完整页头', () => {
  it('各字段都解析出来；老页头的 relations 只把 parent 第一个读成 topic，并记下还有老关系', () => {
    const { meta, body, warnings } = parsePage(FULL);
    expect(meta.status).toBe('部分回答');
    expect(meta.createdAt).toBe('2026-08-30');
    expect(meta.bookId).toBe('bk-123');
    expect(meta.bookIds).toEqual([]);
    expect(meta.mergedFrom).toEqual(['旧问题.md', '更旧的问题.md']);
    expect(meta.topic).toBe('大问题.md');
    expect(meta.legacyRelations).toBe(true);
    expect(body.trim()).toBe('正文第一行。');
    expect(warnings).toEqual([]);
  });

  it('legacyRelations 给迁移读出老 relations 的五组；没有 relations 键是 null', () => {
    expect(legacyRelations(FULL)).toEqual({
      parent: ['大问题.md'], children: [], related: ['概念A.md', '概念B.md'], depends_on: [], conflicts_with: ['反例.md'],
    });
    expect(legacyRelations('---\ntopic: Harness\n---\n')).toBeNull();
  });

  it('页头 topic 优先于老 relations.parent', () => {
    const { meta } = parsePage('---\ntopic: 新主题\nrelations:\n  parent: [旧主题]\n---\n');
    expect(meta.topic).toBe('新主题');
  });

  it('吃得下 CRLF、注释与引号', () => {
    const { meta } = parsePage([
      '---',
      '# 这行是注释',
      'status: "已回答"   # 行尾注释',
      "created_at: '2026-01-02'",
      '---',
      '正文',
    ].join('\r\n'));
    expect(meta.status).toBe('已回答');
    expect(meta.createdAt).toBe('2026-01-02');
  });
});

describe('parsePage — 容错', () => {
  it('缺字段时逐项取默认值', () => {
    const { meta, warnings } = parsePage('---\ncreated_at: 2026-08-30\n---\n正文');
    expect(meta.status).toBe('未解答');
    expect(meta.mergedFrom).toEqual([]);
    expect(meta.bookId).toBeNull();
    expect(meta.topic).toBeNull();
    expect(meta.legacyRelations).toBe(false);
    expect(warnings).toEqual([]);
  });

  it('status 非法值退回未解答并留 warning', () => {
    const { meta, warnings } = parsePage('---\nstatus: 待定\n---\n正文');
    expect(meta.status).toBe('未解答');
    expect(warnings.join()).toContain('status');
  });

  it('relations 写成标量时读不出 topic，其余字段照常', () => {
    const { meta } = parsePage('---\nstatus: 已回答\nrelations: 无\n---\n正文');
    expect(meta.status).toBe('已回答');
    expect(meta.topic).toBeNull();
  });

  it('读不懂的行跳过，不影响同块其他字段', () => {
    const { meta, warnings } = parsePage('---\n这不是 YAML\nstatus: 已回答\n\t- 悬空项\n---\n正文');
    expect(meta.status).toBe('已回答');
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('嵌套 map 里少写几个关系键也不炸', () => {
    const { meta } = parsePage('---\nrelations:\n  parent: [a.md]\n---\n正文');
    expect(meta.topic).toBe('a.md');
    expect(legacyRelations('---\nrelations:\n  parent: [a.md]\n---\n正文')?.conflicts_with).toEqual([]);
  });

  it('merged_from 写成单个标量时按单项列表读', () => {
    const { meta } = parsePage('---\nmerged_from: 旧页.md\n---\n正文');
    expect(meta.mergedFrom).toEqual(['旧页.md']);
  });
});

describe('splitFrontmatter — 围栏', () => {
  it('没有页头时整篇是正文', () => {
    const { block, body, warnings } = splitFrontmatter('# 标题\n\n正文');
    expect(block).toBeNull();
    expect(body).toBe('# 标题\n\n正文');
    expect(warnings).toEqual([]);
    expect(parsePage('# 标题\n\n正文').meta.status).toBe('未解答');
  });

  it('围栏只有一条时不解析，留 warning', () => {
    const { block, body, warnings } = splitFrontmatter('---\nstatus: 已回答\n正文没有闭合');
    expect(block).toBeNull();
    expect(body).toContain('status: 已回答');
    expect(warnings.join()).toContain('未闭合');
  });

  it('正文里的 --- 分隔线不当页头结尾误吃（页头在前）', () => {
    const { meta, body } = parsePage('---\nstatus: 已回答\n---\n正文\n\n---\n\n后半段');
    expect(meta.status).toBe('已回答');
    expect(body).toContain('后半段');
  });
});

describe('setQuestionStatus — 定点回写', () => {
  it('替换已有 status 行，页头其余内容与正文一字不动', () => {
    const next = setQuestionStatus(FULL, '已回答');
    expect(next).toContain('status: 已回答');
    expect(next).not.toContain('status: 部分回答');
    expect(next).toBe(FULL.replace('status: 部分回答', 'status: 已回答'));
    expect(parsePage(next).meta.status).toBe('已回答');
  });

  it('页头缺 status 时补在首行', () => {
    const src = '---\ncreated_at: 2026-08-31\n---\n\n正文';
    const next = setQuestionStatus(src, '部分回答');
    expect(next).toBe('---\nstatus: 部分回答\ncreated_at: 2026-08-31\n---\n\n正文');
    expect(parsePage(next).meta.createdAt).toBe('2026-08-31');
  });

  it('整篇没有页头时在文件头补一个', () => {
    const next = setQuestionStatus('# 标题\n\n正文', '已回答');
    expect(next).toBe('---\nstatus: 已回答\n---\n\n# 标题\n\n正文');
    expect(parsePage(next).body).toContain('# 标题');
  });

  it('围栏未闭合按无页头处理，原文整体留作正文', () => {
    const next = setQuestionStatus('---\nstatus: 已回答\n正文没有闭合', '未解答');
    expect(next.startsWith('---\nstatus: 未解答\n---\n\n')).toBe(true);
    expect(parsePage(next).meta.status).toBe('未解答');
  });

  it('键与冒号之间的多余空格也算 status 行', () => {
    const next = setQuestionStatus('---\nstatus  : 未解答\n---\n正文', '已回答');
    expect(next).toBe('---\nstatus: 已回答\n---\n正文');
  });

  it('缩进的 status 不是顶层键，不误改（新的补在首行）', () => {
    const src = '---\nrelations:\n  status: 未解答\n---\n正文';
    const next = setQuestionStatus(src, '已回答');
    expect(next).toBe('---\nstatus: 已回答\nrelations:\n  status: 未解答\n---\n正文');
    expect(parsePage(next).meta.status).toBe('已回答');
  });

  it('CRLF 与末尾无换行都原样保留', () => {
    expect(setQuestionStatus('---\r\nstatus: 未解答\r\n---\r\n正文', '已回答'))
      .toBe('---\r\nstatus: 已回答\r\n---\r\n正文');
    expect(setQuestionStatus('---\nstatus: 未解答\n---', '已回答')).toBe('---\nstatus: 已回答\n---');
  });
});

describe('setQuestionBookIds — 定点回写', () => {
  it('新增/去重主题原书关联，页头其余内容与正文保留', () => {
    const src = '---\n# 注释\nstatus: 未解答\ncreated_at: 2026-08-31\n---\n\n正文\n';
    const next = setQuestionBookIds(src, [' b1 ', 'b1', 'b2']);
    expect(next).toBe('---\nbook_ids:\n  - b1\n  - b2\n# 注释\nstatus: 未解答\ncreated_at: 2026-08-31\n---\n\n正文\n');
    expect(parsePage(next).meta.bookIds).toEqual(['b1', 'b2']);
  });

  it('替换已有块列表，只改变 book_ids 字段', () => {
    const src = '---\nstatus: 未解答\nbook_ids:\n  - old\n\nrelations:\n  related: [概念]\n---\n正文';
    const next = setQuestionBookIds(src, ['new']);
    expect(next).toBe('---\nstatus: 未解答\nbook_ids:\n  - new\n\nrelations:\n  related: [概念]\n---\n正文');
    expect(legacyRelations(next)?.related).toEqual(['概念']);
  });

  it('保留 CRLF、BOM，并可清空为显式空列表', () => {
    const src = '\uFEFF---\r\nbook_ids: [b1, b2]\r\n---\r\n正文';
    const next = setQuestionBookIds(src, []);
    expect(next).toBe('\uFEFF---\r\nbook_ids: []\r\n---\r\n正文');
  });

  it('无页头时补页头并保留原正文', () => {
    const next = setQuestionBookIds('# 标题\n\n正文', ['b1']);
    expect(next).toBe('---\nbook_ids:\n  - b1\n---\n\n# 标题\n\n正文');
  });

  it('book_ids 只接受数组，标量与未闭合行内数组按非法处理并告警', () => {
    expect(parsePage('---\nbook_ids: bk-1\n---\n正文').meta.bookIds).toEqual([]);
    expect(parsePage('---\nbook_ids: bk-1\n---\n正文').warnings.join()).toContain('book_ids');
    expect(parsePage('---\nbook_ids: [bk-1\n---\n正文').meta.bookIds).toEqual([]);
  });

  it('重复 book_ids 只保留一份，其他页头字段与分隔空行保留', () => {
    const src = '---\nbook_ids: [old]\n\nstatus: 未解答\nbook_ids:\n  - stale\n\ncreated_at: 2026-09-08\n---\n正文';
    const next = setQuestionBookIds(src, ['b1']);
    expect(next).toBe('---\nbook_ids:\n  - b1\n\nstatus: 未解答\n\ncreated_at: 2026-09-08\n---\n正文');
    expect(parsePage(next).meta.bookIds).toEqual(['b1']);
  });
});

describe('setPageTopic — 定点改总结 / 概念 / 实体的归属', () => {
  it('补一行 topic，页头其余字段与正文逐字节保留', () => {
    const src = '---\ncreated_at: 2026-09-01\n---\n\n正文\n';
    expect(setPageTopic(src, 'Harness')).toBe('---\ncreated_at: 2026-09-01\ntopic: Harness\n---\n\n正文\n');
    expect(parsePage(setPageTopic(src, 'Harness')).meta.topic).toBe('Harness');
  });

  it('替换已有 topic', () => {
    expect(setPageTopic('---\ntopic: 甲\nstatus: 未解答\n---\n正文', '乙')).toBe('---\ntopic: 乙\nstatus: 未解答\n---\n正文');
  });

  it('老 relations 只有 parent 时整块去掉；另外四种还有值就只去掉 parent，其余留给迁移', () => {
    const onlyParent = '---\ncreated_at: 2026-09-01\nrelations:\n  parent:\n    - 旧主题\n  children: []\n  related: []\n---\n正文';
    expect(setPageTopic(onlyParent, 'Harness')).toBe('---\ncreated_at: 2026-09-01\ntopic: Harness\n---\n正文');
    const withOthers = setPageTopic(FULL, '新主题');
    expect(withOthers).toContain('topic: 新主题');
    expect(withOthers).not.toContain('大问题.md');
    expect(legacyRelations(withOthers)).toMatchObject({ parent: [], related: ['概念A.md', '概念B.md'], conflicts_with: ['反例.md'] });
    expect(parsePage(withOthers).meta.topic).toBe('新主题');
  });

  it('会被当成行尾注释的主题名包一层引号，读回来仍是原名', () => {
    const next = setPageTopic('---\n---\n正文', '笔记 #1');
    expect(next).toBe('---\ntopic: "笔记 #1"\n---\n正文');
    expect(parsePage(next).meta.topic).toBe('笔记 #1');
  });

  it('保留 CRLF 与 BOM；没有页头时补一个只含归属的页头', () => {
    const src = '\uFEFF---\r\nrelations:\r\n  parent: [旧]\r\n---\r\n正文';
    expect(setPageTopic(src, '新')).toBe('\uFEFF---\r\ntopic: 新\r\n---\r\n正文');
    expect(setPageTopic('# 标题\n\n正文', 'Harness')).toBe('---\ntopic: Harness\n---\n\n# 标题\n\n正文');
  });
});

describe('dropFrontmatterKey', () => {
  it('去掉一个顶层键连同续行，其余逐字节保留', () => {
    expect(dropFrontmatterKey(FULL, 'relations')).toBe(FULL.replace(/relations:[\s\S]*?(?=---)/, ''));
    expect(dropFrontmatterKey('---\nstatus: 已回答\n---\n正文', 'relations')).toBe('---\nstatus: 已回答\n---\n正文');
  });
});

describe('新建模板不再写 relations', () => {
  it('主题、摘录、概念、总结四份模板', () => {
    expect(questionTemplate('未解答')).not.toContain('relations');
    expect(excerptPageContent('bk-1', new Date(2026, 8, 21))).toBe('---\ncreated_at: 2026-09-21\nbook_id: bk-1\n---\n\n');
    expect(knowledgePageContent('Harness 主题', [], new Date(2026, 8, 21))).toBe('---\ncreated_at: 2026-09-21\ntopic: Harness 主题\n---\n\n');
    expect(outputFileContent('Harness')).toBe('---\ntopic: Harness\n---\n\n');
    expect(parsePage(outputFileContent('Harness')).meta.topic).toBe('Harness');
  });
});
