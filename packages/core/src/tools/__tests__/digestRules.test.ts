/**
 * write_feed_digest 的正文校验与规范化（digestRules.ts）。
 *
 * 每条规则至少一个拒绝用例：一级 / 三级标题、二级标题不是分类（给候选）、标题重复、缺今日总结、
 * 段落缺角标、「其余」写成列表、角标找不到 / 多条 / 已删除 / 不在窗口、[[X]] 不是研究主题（给候选）、
 * 冲突指不到主题总结（给候选）、值得留意超 3 条 / 缺理由 / 两个理由 / 理由不在句末、超字数、
 * 空窗口只认一句、写了页头。再加一个完整通过用例，核对规范化结果。
 */

import { describe, it, expect } from 'vitest';

import {
  checkDigest,
  digestVisibleLength,
  digestVisibleWords,
  feedRefsOf,
  type DigestCheckContext,
} from '../digestRules.js';
import { McpToolError, type McpFeedItem } from '../types.js';
import { feedItem } from './stubs.js';

const A = feedItem({ id: 'aaaa1111-0000-full', title: '美联储纪要' });
const B = feedItem({ id: 'bbbb2222-0000-full', title: 'Claude 新模型' });
const C = feedItem({ id: 'cccc3333-0000-full', title: '芯片出口' });
const OLD = feedItem({ id: 'dddd4444-0000-full', title: '上周的旧闻' });
const GONE = feedItem({ id: 'eeee5555-0000-full', title: '删掉的', status: 'ignored' });
const TWIN1 = feedItem({ id: 'ffff0000-1111', title: '双胞胎一' });
const TWIN2 = feedItem({ id: 'ffff0000-2222', title: '双胞胎二' });
const ALL = [A, B, C, OLD, GONE, TWIN1, TWIN2];

/** 校验上下文；角标按正文里出现的短 ID 去 ALL 里按前缀找（同工具里 findFeedItemsByIdPrefix 的口径） */
function ctx(markdown: string, patch: Partial<DigestCheckContext> = {}): DigestCheckContext {
  const feedMatches = new Map<string, McpFeedItem[]>(
    feedRefsOf(markdown).map(ref => [ref, ALL.filter(item => item.id.startsWith(ref))]),
  );
  return {
    categories: ['AI科技', '投资与产业链分析'],
    topics: ['美债', 'AI 安全'],
    summaries: [
      { title: '美债长期利率判断', topics: ['美债'] },
      { title: '游离的总结', topics: [] },
    ],
    feedMatches,
    window: { start: 0, end: 100 },
    windowItemIds: new Set([A.id, B.id, C.id, TWIN1.id, TWIN2.id]),
    ...patch,
  };
}

const check = (markdown: string, patch: Partial<DigestCheckContext> = {}) =>
  checkDigest(markdown, ctx(markdown, patch));

/** 拿到报错文案；没抛错就让用例失败 */
function problemOf(markdown: string, patch: Partial<DigestCheckContext> = {}): string {
  try {
    check(markdown, patch);
  } catch (e) {
    expect(e).toBeInstanceOf(McpToolError);
    return (e as Error).message;
  }
  throw new Error('应该被拒绝，却通过了');
}

const GOOD = [
  '今天的主线是利率：美联储纪要偏鹰[[feed:aaaa1111]]，与《美债长期利率判断》说法不同。',
  '',
  '## ai科技',
  'Claude 发了新模型[[feed:bbbb2222]]，和 [[ai 安全|安全]] 有关。',
  '',
  '## 投资与产业链分析',
  '- 芯片出口又收紧[[feed:CCCC3333]]',
  '',
  '## 值得留意',
  '- 芯片出口管制[[feed:cccc3333]]（与 [[美债]] 相邻）',
  '- 新模型评测[[feed:bbbb2222]]（多个源都在说）。',
  '',
  '## 其余',
  '另有几条零碎更新。',
].join('\n');

describe('checkDigest · 完整通过', () => {
  it('通过并规范化：角标补完整 id、冲突补成链接、主题链接与分类标题摆正大小写', () => {
    const body = check(GOOD);
    expect(body).toBe([
      '今天的主线是利率：美联储纪要偏鹰[[feed:aaaa1111-0000-full]]，与《[[美债长期利率判断]]》说法不同。',
      '',
      '## AI科技',
      'Claude 发了新模型[[feed:bbbb2222-0000-full]]，和 [[AI 安全|安全]] 有关。',
      '',
      '## 投资与产业链分析',
      '- 芯片出口又收紧[[feed:cccc3333-0000-full]]',
      '',
      '## 值得留意',
      '- 芯片出口管制[[feed:cccc3333-0000-full]]（与 [[美债]] 相邻）',
      '- 新模型评测[[feed:bbbb2222-0000-full]]（多个源都在说）。',
      '',
      '## 其余',
      '另有几条零碎更新。',
    ].join('\n'));
  });

  it('角标短 ID 收集：去重、小写', () => {
    expect(feedRefsOf(GOOD)).toEqual(['aaaa1111', 'bbbb2222', 'cccc3333']);
  });
});

describe('checkDigest · 规则 1：标题', () => {
  it('一级标题拒绝', () => {
    expect(problemOf(`# 10月9日 信息速递\n\n${GOOD}`)).toMatch(/第 1 行是一级标题/);
  });

  it('三级标题拒绝', () => {
    expect(problemOf(GOOD.replace('## 其余', '### 其余'))).toMatch(/3 级标题「其余」/);
  });

  it('二级标题不是分类 → 给相近的分类名', () => {
    const message = problemOf(GOOD.replace('## ai科技', '## AI 科技新闻'));
    expect(message).toMatch(/二级标题「AI 科技新闻」不是已有分类，相近的有：AI科技/);
  });

  it('同一个分类写了两节', () => {
    expect(problemOf(`${GOOD}\n\n## AI科技\n又一段[[feed:bbbb2222]]`)).toMatch(/「AI科技」重复了/);
  });
});

describe('checkDigest · 规则 2、3：今日总结与每段角标', () => {
  it('开头缺今日总结', () => {
    expect(problemOf(GOOD.slice(GOOD.indexOf('## ai科技')))).toMatch(/开头缺今日总结/);
  });

  it('分类节里有一段没角标 → 指出节名、第几段、开头几个字', () => {
    const message = problemOf(GOOD.replace('- 芯片出口又收紧[[feed:CCCC3333]]', '- 芯片出口又收紧'));
    expect(message).toMatch(/「投资与产业链分析」节第 1 条（第 7 行「芯片出口又收紧」）没有出处角标/);
  });

  it('「其余」写成列表拒绝', () => {
    expect(problemOf(GOOD.replace('另有几条零碎更新。', '- 一条\n- 两条'))).toMatch(/「其余」节只写一段话/);
  });
});

describe('checkDigest · 规则 4：角标', () => {
  it('找不到条目', () => {
    expect(problemOf(GOOD.replace('aaaa1111]]', '99999999]]'))).toMatch(/\[\[feed:99999999\]\] 找不到条目/);
  });

  it('前缀匹配到多条 → 列候选', () => {
    expect(problemOf(GOOD.replace('aaaa1111]]', 'ffff0000]]')))
      .toMatch(/匹配到多条：ffff0000（双胞胎一）、ffff0000（双胞胎二）/);
  });

  it('已删除的条目', () => {
    expect(problemOf(GOOD.replace('aaaa1111]]', 'eeee5555]]'))).toMatch(/删掉的）用户已经删掉了/);
  });

  it('不在写入时的窗口里', () => {
    expect(problemOf(GOOD.replace('aaaa1111]]', 'dddd4444]]'))).toMatch(/上周的旧闻）不在这次速递的窗口里/);
  });
});

describe('checkDigest · 规则 5、6：研究主题与冲突', () => {
  it('[[X]] 不是研究主题 → 给候选', () => {
    expect(problemOf(GOOD.replace('[[ai 安全|安全]]', '[[AI安全研究]]')))
      .toMatch(/链接 \[\[AI安全研究\]\] 不是研究主题，相近的有：AI 安全/);
  });

  it('冲突指到没挂研究主题的总结 → 拒绝并给候选', () => {
    expect(problemOf(GOOD.replace('美债长期利率判断', '游离的总结'))).toMatch(/《游离的总结》不是哪个研究主题下的主题总结/);
    expect(problemOf(GOOD.replace('美债长期利率判断', '美债利率')))
      .toMatch(/相近的有：《美债长期利率判断》/);
  });

  it('冲突里写了 [[ ]] 也认，不当成研究主题链接', () => {
    const body = check(GOOD.replace('《美债长期利率判断》', '《[[美债长期利率判断]]》'));
    expect(body).toContain('与《[[美债长期利率判断]]》说法不同');
  });
});

describe('checkDigest · 规则 7：值得留意', () => {
  it('超过 3 条', () => {
    const extra = '\n- 再一条[[feed:aaaa1111]]（知识库里还没有）\n- 又一条[[feed:aaaa1111]]（知识库里还没有）';
    expect(problemOf(GOOD.replace('（多个源都在说）。', `（多个源都在说）。${extra}`))).toMatch(/写了 4 条，最多 3 条/);
  });

  it('缺理由', () => {
    expect(problemOf(GOOD.replace('（多个源都在说）', ''))).toMatch(/「值得留意」节第 2 条.*缺理由/);
  });

  it('两个理由', () => {
    expect(problemOf(GOOD.replace('（多个源都在说）', '（知识库里还没有）（多个源都在说）'))).toMatch(/写了 2 个理由/);
  });

  it('理由不在句末', () => {
    expect(problemOf(GOOD.replace('- 新模型评测[[feed:bbbb2222]]（多个源都在说）。', '- （多个源都在说）新模型评测[[feed:bbbb2222]]')))
      .toMatch(/要放在句末/);
  });

  it('「相邻」不带研究主题链接不算理由', () => {
    expect(problemOf(GOOD.replace('（与 [[美债]] 相邻）', '（与美债相邻）'))).toMatch(/缺理由/);
  });
});

describe('checkDigest · 规则 8、9：长度与空窗口', () => {
  it('超过 500 字报当前字数', () => {
    const long = GOOD.replace('另有几条零碎更新。', `${'字'.repeat(480)}。`);
    expect(problemOf(long)).toMatch(/可见字数 \d+，超过 500/);
  });

  it('可见字数不算角标、链接方括号、标记与空白', () => {
    expect(digestVisibleLength('## 分类\n- 一二三[[feed:abc]] [[美债|别名]] **粗**')).toBe(2 + 3 + 2 + 1);
  });

  it('空窗口只认「今天没有新的动态」', () => {
    const empty = { windowItemIds: new Set<string>() };
    expect(check('今天没有新的动态。', empty)).toBe('今天没有新的动态。');
    expect(check('今天没有新的动态', empty)).toBe('今天没有新的动态');
    expect(problemOf('## AI科技\n今天没有新的动态', empty)).toMatch(/只能写一句「今天没有新的动态」/);
  });

  it('写了页头直接拒', () => {
    expect(problemOf(`---\nkind: digest\n---\n${GOOD}`)).toMatch(/页头由工具生成/);
  });

  it('一次把全部问题列出来、编号', () => {
    const message = problemOf(`# 标题\n\n${GOOD.replace('aaaa1111]]', '99999999]]')}`);
    expect(message).toMatch(/有 2 处要改：\n1\. .*一级标题[\s\S]*\n2\. .*找不到条目/);
  });
});

const GOOD_EN = [
  'Rates lead today: the Fed minutes lean hawkish[[feed:aaaa1111]], which differs from "美债长期利率判断".',
  '',
  '## ai科技',
  'A new Claude model is out[[feed:bbbb2222]], relevant to [[ai 安全|safety]].',
  '',
  '## Worth a Look',
  '- Chip export controls[[feed:cccc3333]] (related to [[美债]])',
  '- New model evals[[feed:bbbb2222]] (covered by several feeds).',
  '',
  '## Everything else',
  'A few minor updates.',
].join('\n');

describe('checkDigest · 英文速递', () => {
  it('英文固定节、理由、冲突写法都认，规范化后固定节摆成原文、冲突补成链接', () => {
    expect(check(GOOD_EN)).toBe([
      'Rates lead today: the Fed minutes lean hawkish[[feed:aaaa1111-0000-full]], which differs from "[[美债长期利率判断]]".',
      '',
      '## AI科技',
      'A new Claude model is out[[feed:bbbb2222-0000-full]], relevant to [[AI 安全|safety]].',
      '',
      '## Worth a look',
      '- Chip export controls[[feed:cccc3333-0000-full]] (related to [[美债]])',
      '- New model evals[[feed:bbbb2222-0000-full]] (covered by several feeds).',
      '',
      '## Everything else',
      'A few minor updates.',
    ].join('\n'));
  });

  it('中文界面下英文速递也过得了，英文界面下中文速递也过得了', () => {
    expect(() => check(GOOD_EN, { lang: 'zh' })).not.toThrow();
    expect(() => check(GOOD, { lang: 'en' })).not.toThrow();
  });

  it('英文界面报错是英文：缺理由、其余写成列表、冲突指不到总结', () => {
    const en = { lang: 'en' as const };
    expect(problemOf(GOOD_EN.replace(' (covered by several feeds)', ''), en))
      .toMatch(/"Worth a Look" item 2 \(line 8 .*\) is missing a reason\. .*\(not in your wiki yet\)/);
    expect(problemOf(GOOD_EN.replace('A few minor updates.', '- one\n- two'), en))
      .toMatch(/"Everything else" must be a single paragraph/);
    expect(problemOf(GOOD_EN.replace('美债长期利率判断', '游离的总结'), en))
      .toMatch(/"游离的总结" is not a topic summary under any research topic/);
    expect(problemOf(GOOD_EN.replace('A few minor updates.', '- one\n- two'), en))
      .toMatch(/^The briefing was not written; 1 problem\(s\) to fix:/);
  });

  it('空窗口认英文那句（不分大小写），英文界面报错给英文那句', () => {
    const empty = { windowItemIds: new Set<string>() };
    expect(check('No new updates today.', empty)).toBe('No new updates today.');
    expect(check('no new updates today', empty)).toBe('no new updates today');
    expect(problemOf('## AI\nNothing', { ...empty, lang: 'en' }))
      .toMatch(/must be just the sentence "No new updates today"/);
  });
});

describe('checkDigest · 英文按单词数限长', () => {
  const en = { lang: 'en' as const };
  /** 把「其余」那段补到全文正好 total 个可见单词 */
  const padTo = (total: number) => {
    const base = digestVisibleWords(GOOD_EN);
    return GOOD_EN.replace('A few minor updates.', `A few minor updates.${' word'.repeat(total - base)}`);
  };

  it('可见单词数不算角标与标记，按空白切分', () => {
    expect(digestVisibleWords('## Worth a look\n- one two[[feed:abc]] [[美债|alias]] **bold**')).toBe(3 + 2 + 1 + 1);
  });

  it('英文界面 300 词以内通过', () => {
    expect(() => check(padTo(300), en)).not.toThrow();
  });

  it('英文界面超过 300 词报错，说的是 words', () => {
    expect(problemOf(padTo(301), en))
      .toMatch(/The visible text is 301 words, over the 300-word limit .*cut at least 1 word\./);
  });

  it('中文界面仍按 500 字量，300 多个英文词超字数照报中文', () => {
    expect(problemOf(padTo(301))).toMatch(/可见字数 \d+，超过 500/);
  });
});

describe('checkDigest · 未分类节', () => {
  const withSection = (heading: string) =>
    GOOD.replace('## 值得留意', `## ${heading}\n- 没分组的源也有一条[[feed:ffff0000-1111]]\n\n## 值得留意`);

  it('「未分类」与 Uncategorized（不分大小写）都认作分类节', () => {
    expect(() => check(withSection('未分类'))).not.toThrow();
    expect(() => check(withSection('Uncategorized'), { lang: 'en' })).not.toThrow();
    expect(() => check(withSection('uncategorized'))).not.toThrow();
  });

  it('规范化：中文原样，英文摆成 Uncategorized', () => {
    expect(check(withSection('未分类'))).toContain('\n## 未分类\n');
    expect(check(withSection('UNCATEGORIZED'))).toContain('\n## Uncategorized\n');
  });
});
