import { describe, expect, it } from 'vitest';

import { findModuleFences, parseIndentedModuleFence } from '../wikiModuleFence.js';
import { isPlanOnlyModule } from '../wikiModuleSpec.js';
import { buildSheetMarkdown, buildUnitPageMarkdown, pathInTopic, sheetPageName, progressPage, unitOfPagePath, unitPageName, unitPagePath } from '../planUnitPage.js';

const unit = {
  id: 'u3',
  title: 'Context Engineering',
  hours: 6,
  materials: [
    { title: 'Effective context engineering [blog]', url: 'https://example.com/a b(1)', note: '看前三节', minutes: 40 },
    { title: '', url: 'https://example.com/paper' },
    { title: '坏的', url: '' },
  ],
};

describe('buildUnitPageMarkdown', () => {
  it('学习目标模块 → 学习材料 → 交付模块；模块按单元 id 指定、只用自带学习组件', () => {
    const md = buildUnitPageMarkdown(unit);
    const order = ['预计 6 小时。', '## 学习目标', '<UnitGoals unit="u3" />', '## 学习材料', '## 交付', '<UnitDeliverable unit="u3" />'];
    const at = order.map(part => md.indexOf(part));
    expect(at.every(i => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);

    const fences = findModuleFences(md);
    expect(fences).toHaveLength(2);
    const attrs = fences.map(f => parseIndentedModuleFence(f.raw)!.attrs);
    expect(attrs.map(a => a.id)).toEqual(['goals-u3', 'deliverable-u3']);
    expect(attrs[1].permissions).toEqual(['files', 'data', 'assistant']);
    for (const a of attrs) expect(isPlanOnlyModule(a.format, a.code)).toBe(true);
  });

  it('材料：链接转义、备注与分钟、没标题用链接、没链接的跳过', () => {
    const md = buildUnitPageMarkdown(unit);
    expect(md).toContain('- [Effective context engineering \\[blog\\]](https://example.com/a%20b%281%29)：看前三节，约 40 分钟。');
    expect(md).toContain('- [https://example.com/paper](https://example.com/paper)\n');
    expect(md).not.toContain('坏的');
  });

  it('没有材料写一句说明；英文版', () => {
    expect(buildUnitPageMarkdown({ id: 'u1', title: 'x' })).toContain('计划里没有列材料');
    const en = buildUnitPageMarkdown({ id: 'U 1', title: 'x', materials: [{ title: 'Doc', url: 'https://d', minutes: 10 }] }, 'en');
    expect(en).toContain('## Study materials');
    expect(en).toContain('- [Doc](https://d): about 10 min.');
    expect(en).toContain('"id":"goals-u-1"');
    expect(en).not.toMatch(/[一-鿿]/);
  });
});

describe('unitPageName', () => {
  it('两位序号 + 标题，去掉文件名里不能有的字符', () => {
    expect(unitPageName(2, 'Context Engineering')).toBe('03 Context Engineering');
    expect(unitPageName(10, 'A/B: 测试?')).toBe('11 A B 测试');
    expect(unitPageName(0, '  ')).toBe('01 Unit');
  });
});

describe('unitOfPagePath：页面是哪个单元的单元页或作答页', () => {
  const units = [{ id: 'u1', page: '01 基础/01 基础.md' }, { id: 'u2' }];
  const progress = { 'page-u2': { page: '02 进阶/02 进阶.md' }, 'sheet-u2': { page: '02 进阶/作答' } };

  it('单元页看进度 page-<单元>，老数据看 unit.page；作答页看 sheet-<单元>；不分大小写、补 .md', () => {
    expect(unitOfPagePath(units, 'AI/计划/02 进阶/02 进阶.md', 'AI', '计划', progress)).toMatchObject({ index: 1, role: 'unit', unit: { id: 'u2' } });
    expect(unitOfPagePath(units, 'AI/计划/01 基础/01 基础.md', 'AI', '计划', progress)).toMatchObject({ index: 0, role: 'unit' });
    expect(unitOfPagePath(units, 'ai/计划/02 进阶/作答.MD', 'AI', '计划', progress)).toMatchObject({ index: 1, role: 'sheet' });
    expect(unitOfPagePath(units, 'AI/01 基础/01 基础.md', 'AI', '', {})).toMatchObject({ index: 0, role: 'unit' });
    expect(unitOfPagePath(units, 'AI/计划/别的.md', 'AI', '计划', progress)).toBeNull();
    expect(unitOfPagePath(undefined, 'AI/x.md', 'AI', '', {})).toBeNull();
    expect(unitOfPagePath(units, 'AI/x.md', null, '', {})).toBeNull();
  });

  it('pathInTopic / progressPage / unitPagePath', () => {
    expect(pathInTopic('计划', '/01/a.md')).toBe('计划/01/a.md');
    expect(pathInTopic('', '01/a.md')).toBe('01/a.md');
    expect(progressPage(progress, 'sheet-u2')).toBe('02 进阶/作答');
    expect(progressPage({ x: { page: '  ' } }, 'x')).toBeNull();
    expect(unitPagePath({ id: 'u1', page: 'old.md' }, { 'page-u1': { page: 'new.md' } })).toBe('new.md');
    expect(unitPagePath({ id: 'u1' }, {})).toBeNull();
  });
});

describe('buildSheetMarkdown：笔记作答页', () => {
  it('页顶作答页组件（只 import 计划组件、带单元），每题一个「## n. 题目」+ 引用块提示；题目里的换行压成一行', () => {
    const md = buildSheetMarkdown('u3', [{ id: 'p1', q: '讲讲\n上下文', hint: '从哪\n几方面' }, { id: 'p2', q: '对比两种做法' }], 'zh');
    expect(md).toContain('import { DeliverableSheet } from "@/components/plan"');
    expect(md).toContain('<DeliverableSheet unit="u3" />');
    expect(md).toContain('"permissions":["data","assistant"]');
    expect(md).toContain('## 1. 讲讲 上下文\n\n> 从哪 几方面\n\n## 2. 对比两种做法\n');
    const fences = findModuleFences(md);
    expect(fences).toHaveLength(1);
    const attrs = parseIndentedModuleFence(fences[0].raw)!.attrs;
    expect(attrs.id).toBe('sheet-u3');
    expect(isPlanOnlyModule(attrs.format, attrs.code)).toBe(true);
  });

  it('作答页名字：单元页名加「笔记」', () => {
    expect(sheetPageName('03 Context Engineering.md')).toBe('03 Context Engineering 笔记');
    expect(sheetPageName('03 Context', 'en')).toBe('03 Context Notes');
  });
});
