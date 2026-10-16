import { describe, it, expect } from 'vitest';
import {
  emptyMeta, metaFields, parsePage, serializeWikiMeta, setOutputParent, setOutputTopic, setQuestionBookIds,
  setQuestionStatus, splitFrontmatter, type WikiMeta,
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
  it('五项字段都解析出来', () => {
    const { meta, body, warnings } = parsePage(FULL);
    expect(meta.status).toBe('部分回答');
    expect(meta.createdAt).toBe('2026-08-30');
    expect(meta.bookId).toBe('bk-123');
    expect(meta.bookIds).toEqual([]);
    expect(meta.mergedFrom).toEqual(['旧问题.md', '更旧的问题.md']);
    expect(meta.relations.parent).toEqual(['大问题.md']);
    expect(meta.relations.children).toEqual([]);
    expect(meta.relations.related).toEqual(['概念A.md', '概念B.md']);
    expect(meta.relations.dependsOn).toEqual([]);
    expect(meta.relations.conflictsWith).toEqual(['反例.md']);
    expect(body.trim()).toBe('正文第一行。');
    expect(warnings).toEqual([]);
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
    expect(meta.relations.parent).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('status 非法值退回未解答并留 warning', () => {
    const { meta, warnings } = parsePage('---\nstatus: 待定\n---\n正文');
    expect(meta.status).toBe('未解答');
    expect(warnings.join()).toContain('status');
  });

  it('relations 写成标量时整块忽略，其余字段照常', () => {
    const { meta, warnings } = parsePage('---\nstatus: 已回答\nrelations: 无\n---\n正文');
    expect(meta.status).toBe('已回答');
    expect(meta.relations.parent).toEqual([]);
    expect(warnings.join()).toContain('relations');
  });

  it('读不懂的行跳过，不影响同块其他字段', () => {
    const { meta, warnings } = parsePage('---\n这不是 YAML\nstatus: 已回答\n\t- 悬空项\n---\n正文');
    expect(meta.status).toBe('已回答');
    expect(warnings.length).toBeGreaterThan(0);
  });

  it('嵌套 map 里少写几个关系键也不炸', () => {
    const { meta } = parsePage('---\nrelations:\n  parent: [a.md]\n---\n正文');
    expect(meta.relations.parent).toEqual(['a.md']);
    expect(meta.relations.conflictsWith).toEqual([]);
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
    expect(parsePage(next).meta.relations.related).toEqual(['概念']);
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

describe('setOutputParent — 定点改主题页的归属', () => {
  it('setOutputTopic 写成单元素数组，替换掉原来的（含存量多值）', () => {
    const src = '---\nrelations:\n  parent:\n    - 甲\n    - 乙\n---\n正文';
    const next = setOutputTopic(src, '丙');
    expect(next).toBe('---\nrelations:\n  parent:\n    - 丙\n---\n正文');
    expect(parsePage(next).meta.relations.parent).toEqual(['丙']);
  });

  it('替换已有 parent 块，relations 的其余字段与正文逐字节保留', () => {
    const next = setOutputParent(FULL, ['新主题']);
    expect(next).toBe(FULL.replace('    - 大问题.md', '    - 新主题'));
    const { meta } = parsePage(next);
    expect(meta.relations.parent).toEqual(['新主题']);
    expect(meta.relations.related).toEqual(['概念A.md', '概念B.md']);
    expect(meta.relations.conflictsWith).toEqual(['反例.md']);
  });

  it('行内空列表换成块列表，去重且保留标题原样', () => {
    const src = '---\nrelations:\n  parent: []\n  children: []\n---\n\n正文\n';
    const next = setOutputParent(src, [' Harness ', 'Harness']);
    expect(next).toBe('---\nrelations:\n  parent:\n    - Harness\n  children: []\n---\n\n正文\n');
  });

  it('清空归属写成显式空列表（挪出主题）', () => {
    const src = '---\nrelations:\n  parent:\n    - Harness\n  related: []\n---\n正文';
    expect(setOutputParent(src, [])).toBe('---\nrelations:\n  parent: []\n  related: []\n---\n正文');
  });

  it('会被当成行尾注释的主题名包一层引号，读回来仍是原名', () => {
    const src = '---\nrelations:\n  parent: []\n---\n正文';
    const next = setOutputParent(src, ['笔记 #1']);
    expect(next).toBe('---\nrelations:\n  parent:\n    - "笔记 #1"\n---\n正文');
    expect(parsePage(next).meta.relations.parent).toEqual(['笔记 #1']);
  });

  it('页头里没有 relations / 没有 parent 时补出来，其余字段不动', () => {
    const noRelations = '---\nstatus: 未解答\n---\n正文';
    expect(setOutputParent(noRelations, ['Harness']))
      .toBe('---\nrelations:\n  parent:\n    - Harness\nstatus: 未解答\n---\n正文');
    const noParent = '---\nrelations:\n  children: []\n---\n正文';
    expect(setOutputParent(noParent, ['Harness']))
      .toBe('---\nrelations:\n  parent:\n    - Harness\n  children: []\n---\n正文');
  });

  it('保留 CRLF 与 BOM；没有页头时补一个只含归属的页头', () => {
    const src = '﻿---\r\nrelations:\r\n  parent: [旧]\r\n---\r\n正文';
    expect(setOutputParent(src, ['新'])).toBe('﻿---\r\nrelations:\r\n  parent:\r\n    - 新\r\n---\r\n正文');
    expect(setOutputParent('# 标题\n\n正文', ['Harness']))
      .toBe('---\nrelations:\n  parent:\n    - Harness\n---\n\n# 标题\n\n正文');
  });

  it('往返一致：写进去的归属再读出来是同一份', () => {
    for (const names of [['A'], ['A', 'B'], []]) {
      const next = setOutputParent(FULL, names);
      expect(parsePage(next).meta.relations.parent).toEqual(names);
      expect(parsePage(next).body).toBe(parsePage(FULL).body);
    }
  });
});

describe('serializeWikiMeta — 页头整份序列化（MCP 写页头走它）', () => {
  const ALL = ['status', 'created_at', 'book_id', 'book_ids', 'merged_from', 'relations'] as const;

  it('往返一致：任意 meta 序列化出去再解析回来逐字段相等', () => {
    const metas: WikiMeta[] = [
      emptyMeta(),
      parsePage(FULL).meta,
      {
        ...emptyMeta(),
        status: '已回答',
        createdAt: '2026-09-21',
        bookId: 'bk-1',
        bookIds: ['bk-1', 'bk-2'],
        mergedFrom: ['旧问题.md'],
        relations: {
          // 前后空白不进往返：解析器的 unquote 会 trim，而页面标题就是文件名，本来也不带空白
          parent: ['Harness'], children: ['子页'], related: ['带 # 号的页', "带'引号的页"],
          dependsOn: [], conflictsWith: ['反例'],
        },
      },
    ];
    for (const meta of metas) {
      const text = `${serializeWikiMeta(meta, { fields: ALL })}\n正文。\n`;
      expect(parsePage(text).meta).toEqual(meta);
      expect(parsePage(text).warnings).toEqual([]);
      expect(parsePage(text).body).toBe('\n正文。\n');
    }
  });

  it('不传 fields 时只写有内容的字段，空 meta 只剩 relations', () => {
    expect(serializeWikiMeta(emptyMeta())).toBe(
      '---\nrelations:\n  parent: []\n  children: []\n  related: []\n  depends_on: []\n  conflicts_with: []\n---\n',
    );
  });

  it('四份新建模板：解析再序列化，逐字节等于模板自己的页头', () => {
    const templates = [
      questionTemplate('未解答'),
      excerptPageContent('bk-1', new Date(2026, 8, 21)),
      knowledgePageContent('Harness 主题', [], new Date(2026, 8, 21)),
      outputFileContent('Harness'),
    ];
    for (const template of templates) {
      const present = metaFields(template);
      const head = serializeWikiMeta(parsePage(template).meta, present);
      expect(head).toBe(template.slice(0, template.length - parsePage(template).body.length));
    }
  });

  it('metaFields 只报页头里真有的字段', () => {
    expect(metaFields(outputFileContent('Harness'))).toEqual({ fields: ['relations'], relationKeys: ['parent'] });
    expect(metaFields('没有页头的正文')).toEqual({ fields: [], relationKeys: [] });
    expect(metaFields(excerptPageContent('bk-1')).fields).toEqual(['created_at', 'book_id', 'relations']);
  });
});
