import { describe, it, expect } from 'vitest';
import { parsePage, splitFrontmatter } from '../frontmatter';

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
