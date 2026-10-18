/**
 * write_feed_digest：工具这一层的编排（正文规则的逐条用例在 digestRules.test.ts）。
 *
 * 覆盖：完整通过时按写入时的窗口拼页头落盘、返回日期 / 窗口 / 是否覆盖；用户编辑过的那天直接拒绝
 * （规则 10，最先判，连条目都不去查）；不通过一个字都不写；date 参数的默认值与格式；窗口按写入时
 * 重算（素材之后又到的条目也能引用）；分类名同名去重后交给校验。
 */

import { describe, it, expect, vi } from 'vitest';

import { parseDigestFile } from '../digest.js';
import { McpToolError, type McpDigestEntry } from '../types.js';
import { writeFeedDigest } from '../writeFeedDigest.js';
import { deps, feedItem } from './stubs.js';

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 9, 10, 8, 0).getTime();
const LATEST = NOW - HOUR;

const prev: McpDigestEntry = {
  date: '2026-10-09',
  meta: {
    date: '2026-10-09', windowStart: null, windowEnd: LATEST - 20 * HOUR, generatedAt: null,
    generator: 'claude-scheduled', editedByUser: false,
  },
};
const A = feedItem({ id: 'aaaa1111-full', feedId: 'f1', title: '模型发布', fetchedAt: LATEST - HOUR });
const B = feedItem({ id: 'bbbb2222-full', feedId: 'f1', title: '刚到的', fetchedAt: LATEST });

const BODY = [
  '今天模型发布是主线[[feed:aaaa1111]]。',
  '',
  '## AI科技',
  '刚到一条补充[[feed:bbbb2222]]，和 [[美债]] 无关。',
].join('\n');

function writing(patch = {}) {
  return deps({
    listFeedFolders: async () => [
      { id: 'd1', name: 'AI科技', position: 0 },
      { id: 'd2', name: 'AI科技', position: 1 },
    ],
    listDigests: async () => [prev],
    latestFeedItemFetchedAt: async () => LATEST,
    listFeedItemsFetchedBetween: async () => [A, B],
    findFeedItemsByIdPrefix: async prefix => [A, B].filter(item => item.id.startsWith(prefix)),
    listResearchTopics: async () => ['美债'],
    writeDigest: vi.fn().mockResolvedValue(undefined),
    ...patch,
  });
}

describe('write_feed_digest', () => {
  it('通过 → 拼页头落盘（窗口接上一份、按写入时重算），返回日期、窗口、未覆盖', async () => {
    const d = writing();
    const result = await writeFeedDigest({ markdown: BODY }, d, NOW) as Record<string, unknown>;

    expect(d.writeDigest).toHaveBeenCalledTimes(1);
    const [date, text] = (d.writeDigest as ReturnType<typeof vi.fn>).mock.calls[0] as [string, string];
    expect(date).toBe('2026-10-10');
    const { meta, body } = parseDigestFile(text, date);
    // 窗口对齐到整分钟、两端都含：end 是最晚到达那一分钟的最后一毫秒
    expect(meta).toEqual({
      date: '2026-10-10', windowStart: LATEST - 20 * HOUR, windowEnd: LATEST + 59_999, generatedAt: NOW,
      generator: 'claude-scheduled', editedByUser: false,
    });
    expect(text).toContain('kind: digest\n');
    expect(body).toBe(`${BODY.replace('aaaa1111]]', 'aaaa1111-full]]').replace('bbbb2222]]', 'bbbb2222-full]]')}\n`);
    expect(result).toMatchObject({
      date: '2026-10-10',
      window_start: new Date(LATEST - 20 * HOUR).toISOString(),
      window_end: new Date(LATEST + 59_999).toISOString(),
      overwritten: false,
      cited_items: ['aaaa1111', 'bbbb2222'],
    });
    expect(result.note).toMatch(/订阅 › 每日速递/);
  });

  it('同一天已有没被改过的旧稿 → 覆盖并说明', async () => {
    const old: McpDigestEntry = { date: '2026-10-10', meta: { ...prev.meta, date: '2026-10-10' } };
    const result = await writeFeedDigest({ markdown: BODY }, writing({ listDigests: async () => [prev, old] }), NOW) as {
      overwritten: boolean; note: string;
    };
    expect(result.overwritten).toBe(true);
    expect(result.note).toMatch(/已覆盖/);
  });

  it('用户编辑过这一天 → 照样重写，页头保留 edited_by_user，回执提醒告诉用户会出批注', async () => {
    const edited: McpDigestEntry = { date: '2026-10-10', meta: { ...prev.meta, date: '2026-10-10', editedByUser: true } };
    const d = writing({ listDigests: async () => [prev, edited] });
    const result = await writeFeedDigest({ markdown: BODY }, d, NOW) as { edited_by_user: boolean; note: string; overwritten: boolean };
    const text = (d.writeDigest as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
    expect(parseDigestFile(text, '2026-10-10').meta.editedByUser).toBe(true);
    expect(result).toMatchObject({ edited_by_user: true, overwritten: true });
    expect(result.note).toMatch(/改过的地方会以批注显示，可以逐条保留或撤销/);
  });

  it('校验不过 → McpToolError，不落盘', async () => {
    const d = writing();
    await expect(writeFeedDigest({ markdown: `# 标题\n\n${BODY}` }, d, NOW)).rejects.toBeInstanceOf(McpToolError);
    expect(d.writeDigest).not.toHaveBeenCalled();
  });

  it('引用了窗口外的条目（上一份已经写过的）→ 拒绝', async () => {
    const d = writing({ listFeedItemsFetchedBetween: async () => [B] });
    await expect(writeFeedDigest({ markdown: BODY }, d, NOW)).rejects.toThrow(/模型发布）不在这次速递的窗口里/);
  });

  it('date：不传是本机今天，传了按它，格式不对说怎么写', async () => {
    const d = writing({ listDigests: async () => [] });
    await writeFeedDigest({ markdown: BODY, date: '2026-10-11' }, d, NOW);
    expect((d.writeDigest as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('2026-10-11');
    await expect(writeFeedDigest({ markdown: BODY, date: '10/11' }, d, NOW)).rejects.toThrow(/写成 YYYY-MM-DD/);
  });

  it('正文没传 → 说要传什么（入口是 edit_page，对模型说 body）', async () => {
    await expect(writeFeedDigest({}, writing(), NOW)).rejects.toThrow(/缺少 body 参数/);
  });

  it('空窗口只写一句', async () => {
    const d = writing({ latestFeedItemFetchedAt: async () => LATEST - 30 * HOUR });
    await writeFeedDigest({ markdown: '今天没有新的动态。' }, d, NOW);
    const text = (d.writeDigest as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
    expect(parseDigestFile(text, '2026-10-10').body).toBe('今天没有新的动态。\n');
    await expect(writeFeedDigest({ markdown: BODY }, d, NOW)).rejects.toThrow(/只能写一句/);
  });

  it('英文界面：英文速递照写，报错是英文', async () => {
    const d = writing({ uiLanguage: async () => 'en' });
    const english = [
      'Model launch leads today[[feed:aaaa1111]].',
      '',
      '## Worth a look',
      '- A fresh follow-up[[feed:bbbb2222]] (not in your wiki yet)',
    ].join('\n');
    await writeFeedDigest({ markdown: english }, d, NOW);
    const text = (d.writeDigest as ReturnType<typeof vi.fn>).mock.calls[0][1] as string;
    expect(parseDigestFile(text, '2026-10-10').body).toContain('## Worth a look');
    await expect(writeFeedDigest({ markdown: english.replace(' (not in your wiki yet)', '') }, d, NOW))
      .rejects.toThrow(/is missing a reason/);
  });

  it('英文界面：返回提示、缺参数、日期、用户改过都说英文', async () => {
    const en = (patch = {}) => writing({ uiLanguage: async () => 'en', ...patch });
    const result = await writeFeedDigest({ markdown: BODY }, en(), NOW) as { note: string };
    expect(result.note).toBe('Written. Open Feeds › Daily digest in Reading to see it.');
    await expect(writeFeedDigest({}, en(), NOW)).rejects.toThrow(/^Missing the body parameter/);
    await expect(writeFeedDigest({ markdown: BODY, date: '10/10' }, en(), NOW)).rejects.toThrow(/^Unrecognized date "10\/10"/);
    const edited = { ...prev, date: '2026-10-10', meta: { ...prev.meta, date: '2026-10-10', editedByUser: true } };
    const rewritten = await writeFeedDigest({ markdown: BODY }, en({ listDigests: async () => [prev, edited] }), NOW) as { note: string };
    expect(rewritten.note).toMatch(/annotations they can keep or undo one by one/);
  });

  it('「未分类」节（中英两种写法）能写进去：没分组的源不再被拒', async () => {
    const withUncategorized = (heading: string) => `${BODY}\n\n## ${heading}\n还有一条[[feed:aaaa1111]]。`;
    const d = writing();
    await expect(writeFeedDigest({ markdown: withUncategorized('未分类') }, d, NOW)).resolves.toBeTruthy();
    await expect(writeFeedDigest({ markdown: withUncategorized('Uncategorized') }, writing({ uiLanguage: async () => 'en' }), NOW))
      .resolves.toBeTruthy();
  });
});
