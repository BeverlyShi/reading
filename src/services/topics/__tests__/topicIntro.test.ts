// @vitest-environment node
/**
 * topicIntro.test.ts — 主题介绍.md 的纯函数：补一行（空文件补开头、不重复补、紧跟列表 / 隔空行）、
 * 删行（认别名 / 带目录 / 带 .md 的写法，围栏里的不动）、撤销插回原位、简介压成一行。
 */
import { describe, expect, it } from 'vitest';
import {
  appendIntro, introLine, introTitles, normalizeIntro, removeIntros, restoreIntros, TOPIC_INTRO_HEADER,
} from '../topicIntro';

describe('appendIntro', () => {
  it('文件不存在：补开头说明，隔一个空行写第一条', () => {
    expect(appendIntro(null, '美债', '收益率由什么决定')).toBe(`${TOPIC_INTRO_HEADER}\n- [[美债]]：收益率由什么决定\n`);
  });

  it('上一行是列表项就紧接着写；已有这个主题不重复补', () => {
    const text = '# 主题介绍\n\n- [[美债]]：一\n';
    const next = appendIntro(text, 'AI日报', '二');
    expect(next).toBe('# 主题介绍\n\n- [[美债]]：一\n- [[AI日报]]：二\n');
    expect(appendIntro(next, '美债', '别的')).toBe(next);
  });

  it('换行符跟着文件走', () => {
    expect(appendIntro('# 主题介绍\r\n\r\n- [[甲]]：一\r\n', '乙', '二')).toBe('# 主题介绍\r\n\r\n- [[甲]]：一\r\n- [[乙]]：二\r\n');
  });

  it('简介压成一行', () => {
    expect(normalizeIntro('  研究什么\n\n关注什么  ')).toBe('研究什么 关注什么');
    expect(introLine('甲', '一\n二')).toBe('- [[甲]]：一 二');
  });
});

describe('removeIntros / restoreIntros', () => {
  const text = [
    '# 主题介绍',
    '',
    '- [[美债]]：一',
    '* [[questions/AI日报.md|日报]]：二',
    '```',
    '- [[美债]]：围栏里的是示例',
    '```',
    '- [[视频模型评测]]：三',
  ].join('\n');

  it('认带目录 / 带 .md / 别名的写法，围栏里的不算', () => {
    expect(introTitles(text)).toEqual(['美债', 'AI日报', '视频模型评测']);
  });

  it('删掉指定主题的行，撤销插回原位', () => {
    const { text: next, removed } = removeIntros(text, ['美债', 'AI日报']);
    expect(next).toBe(['# 主题介绍', '', '```', '- [[美债]]：围栏里的是示例', '```', '- [[视频模型评测]]：三'].join('\n'));
    expect(removed.map(r => r.title)).toEqual(['美债', 'AI日报']);
    expect(restoreIntros(next, removed)).toBe(text);
  });

  it('没有命中原样返回；撤销时已经又有同名行就跳过', () => {
    expect(removeIntros(text, ['不存在'])).toEqual({ text, removed: [] });
    const { text: next, removed } = removeIntros(text, ['美债']);
    const readded = appendIntro(next, '美债', '新简介');
    expect(restoreIntros(readded, removed)).toBe(readded);
  });
});
