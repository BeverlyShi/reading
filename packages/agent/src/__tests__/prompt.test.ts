import { describe, expect, it } from 'vitest';

import { freshClaudeMd } from '@reading/core/wiki/claudeMd';

import { claudeMdForAgent, rememberedSection } from '../prompt.js';

describe('rememberedSection：CLAUDE.md 只取「记住的事」那一节', () => {
  it('取到下一个一二级标题为止，三级标题算在节里', () => {
    const text = '# 规范\n\n长长的规范\n\n## 记住的事\n\n- 速递按标题加一句话写\n\n### 细则\n\n- 链接放最后\n\n## 铁律\n\n- 不编造\n';
    expect(rememberedSection(text)).toBe('## 记住的事\n\n- 速递按标题加一句话写\n\n### 细则\n\n- 链接放最后');
  });

  it('英文 wiki 认 Things to remember；在文件末尾也行', () => {
    expect(rememberedSection('# Rules\n\n## Things to remember\n\n- keep it short')).toBe('## Things to remember\n\n- keep it short');
  });

  it('没有这一节、或这一节是空的，返回 null', () => {
    expect(rememberedSection('# 规范\n\n## 铁律\n\n- 不编造')).toBeNull();
    expect(rememberedSection('## 记住的事\n\n\n## 铁律\n\n- 不编造')).toBeNull();
  });
});

describe('claudeMdForAgent：分过区的带整个用户区', () => {
  it('维护区不带，用户区整个带（不止「记住的事」）', () => {
    const text = `${freshClaudeMd('zh')}\n- 英文资料用中文总结\n\n## 我的习惯\n\n- 先写结论\n`;
    expect(claudeMdForAgent(text)).toBe('## 记住的事\n\n- 英文资料用中文总结\n\n## 我的习惯\n\n- 先写结论');
  });

  it('用户区只有空标题：不带', () => {
    expect(claudeMdForAgent(freshClaudeMd('en'))).toBeNull();
  });

  it('还没分区：照旧只取「记住的事」', () => {
    expect(claudeMdForAgent('# 规范\n\n## 记住的事\n\n- 简短\n\n## 铁律\n\n- 不编造')).toBe('## 记住的事\n\n- 简短');
  });
});
