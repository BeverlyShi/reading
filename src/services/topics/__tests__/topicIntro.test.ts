// @vitest-environment node
/**
 * topicIntro.test.ts — 主题介绍.md 的纯函数：补一行（空文件补开头、不重复补、紧跟列表 / 隔空行）、
 * 删行（认别名 / 带目录 / 带 .md 的写法，围栏里的不动）、撤销插回原位、简介压成一行；
 * 状态括号（新旧两种行格式的解析、改状态、一次性升级）。
 */
import { describe, expect, it } from 'vitest';
import {
  appendIntro, dropEmptyDuplicateIntros, introEntries, introLine, introOf, introTitles, normalizeIntro, parseIntroStatus, removeIntros, restoreIntros,
  setIntroStatuses, TOPIC_INTRO_HEADER, upgradeIntroText,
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

describe('行里的研究状态', () => {
  it('新格式解析出状态与简介；老格式没有括号 = 不改状态；认不出的括号留在简介里', () => {
    const text = [
      '# 主题介绍',
      '',
      '- [[美债]]（研究中）：收益率由什么决定',
      '- [[AI日报]]：老格式的简介',
      '- [[视频模型]](阶段完成): 半角也认',
      '- [[空简介]]（待研究）：',
      '- [[括号开头]]（第一版）说明',
      '- [[英文写法]]（In progress）：x',
    ].join('\n');
    const entries = introEntries(text);
    expect(entries.get('美债')).toEqual({ status: '部分回答', intro: '收益率由什么决定' });
    expect(entries.get('AI日报')).toEqual({ status: null, intro: '老格式的简介' });
    expect(entries.get('视频模型')).toEqual({ status: '已回答', intro: '半角也认' });
    expect(entries.get('空简介')).toEqual({ status: '未解答', intro: null });
    expect(entries.get('括号开头')).toEqual({ status: null, intro: '（第一版）说明' });
    expect(entries.get('英文写法')?.status).toBe('部分回答');
    expect(introOf(text, '美债')).toBe('收益率由什么决定');
    expect(introOf(text, '空简介')).toBeNull();
    expect(parseIntroStatus('未解答')).toBe('未解答');
    expect(parseIntroStatus('瞎写')).toBeNull();
  });

  it('写出来的行带界面叫法', () => {
    expect(introLine('美债', '简介', '已回答')).toBe('- [[美债]]（阶段完成）：简介');
    expect(appendIntro('# 主题介绍\n', '新主题', '', '未解答')).toBe('# 主题介绍\n\n- [[新主题]]（待研究）：\n');
  });

  it('改状态：只换括号，链接写法与简介原样；老格式补上括号；没有这一行在末尾补一行；文件不存在先补开头', () => {
    const text = '# 主题介绍\n\n- [[美债|债]]（待研究）：一\n- [[AI日报]]：二\n';
    expect(setIntroStatuses(text, [{ title: '美债', status: '部分回答' }, { title: 'AI日报', status: '已回答' }]))
      .toBe('# 主题介绍\n\n- [[美债|债]]（研究中）：一\n- [[AI日报]]（阶段完成）：二\n');
    expect(setIntroStatuses(text, [{ title: '美债', status: '未解答' }])).toBe(text);
    expect(setIntroStatuses(text, [{ title: '新的', status: '未解答' }])).toBe(`${text}- [[新的]]（待研究）：\n`);
    expect(setIntroStatuses(null, [{ title: '新的', status: '已回答' }])).toBe(`${TOPIC_INTRO_HEADER}\n- [[新的]]（阶段完成）：\n`);
  });

  it('一次性升级：老格式的行补上当前状态，已写状态的不动，缺行的补上，不认识的主题不动；升级过的再跑原样', () => {
    const text = '# 主题介绍\n\n- [[美债]]：一\n- [[AI日报]]（阶段完成）：二\n- [[已删的主题]]：三\n';
    const topics = [
      { title: '美债', status: '部分回答' as const },
      { title: 'AI日报', status: '未解答' as const },
      { title: '新主题', status: '未解答' as const },
    ];
    const next = upgradeIntroText(text, topics);
    expect(next).toBe('# 主题介绍\n\n- [[美债]]（研究中）：一\n- [[AI日报]]（阶段完成）：二\n- [[已删的主题]]：三\n- [[新主题]]（待研究）：\n');
    expect(upgradeIntroText(next, topics)).toBe(next);
    expect(upgradeIntroText(null, [])).toBeNull();
    expect(upgradeIntroText(null, [topics[0]])).toBe(`${TOPIC_INTRO_HEADER}\n- [[美债]]（研究中）：\n`);
  });
});

describe('dropEmptyDuplicateIntros', () => {
  it('同名两行：去掉空简介那行，留写了简介的', () => {
    const text = '# 主题介绍\n\n- [[甲]]（待研究）：简介甲\n- [[乙]]（待研究）：\n- [[甲]]（待研究）：\n';
    expect(dropEmptyDuplicateIntros(text)).toBe('# 主题介绍\n\n- [[甲]]（待研究）：简介甲\n- [[乙]]（待研究）：\n');
  });

  it('空行在前也去掉；都空着留第一行；两行都写了简介不动', () => {
    expect(dropEmptyDuplicateIntros('- [[甲]]（待研究）：\n- [[甲]]（研究中）：简介\n')).toBe('- [[甲]]（研究中）：简介\n');
    expect(dropEmptyDuplicateIntros('- [[甲]]（待研究）：\n- [[甲]]（待研究）：\n')).toBe('- [[甲]]（待研究）：\n');
    const both = '- [[甲]]：一\n- [[甲]]：二\n';
    expect(dropEmptyDuplicateIntros(both)).toBe(both);
  });
});
