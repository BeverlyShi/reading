import { describe, expect, it } from 'vitest';

import { freshClaudeMd } from '@reading/core/wiki/claudeMd';

import { claudeMdForAgent, formatNote, rememberedSection } from '../prompt.js';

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

describe('formatNote：撤销这一轮后告诉模型', () => {
  it('撤销：列恢复了的文件、没恢复的，提醒先重读、别写回', () => {
    expect(formatNote({ kind: 'undo', redo: false, restored: ['T/甲.md'], conflicts: ['T/乙.md'] }, 'zh')).toBe(
      '[用户撤销了你的一轮改动，这些文件已回到那一轮之前的样子：T/甲.md。对话里更早写进去的内容现在已不在文件里。 '
        + '这些没能恢复，保持原样：T/乙.md。 再动这些文件前先重新读；用户没要求就不要把撤销掉的改动再写回去。]',
    );
  });

  it('重做说文件回到改完的样子；什么都没动返回 null；文件多时只列前 20 个', () => {
    expect(formatNote({ kind: 'undo', redo: true, restored: ['a.md'], conflicts: [] }, 'zh')).toMatch(/恢复了，这些文件回到你改完的样子：a\.md/);
    expect(formatNote({ kind: 'undo', redo: false, restored: [], conflicts: [] }, 'zh')).toBeNull();
    const files = Array.from({ length: 25 }, (_, i) => `f${i}.md`);
    expect(formatNote({ kind: 'undo', redo: false, restored: files, conflicts: [] }, 'en')).toMatch(/f19\.md and 5 more/);
  });
});
