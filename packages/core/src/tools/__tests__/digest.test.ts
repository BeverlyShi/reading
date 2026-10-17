/**
 * 信息速递的文件契约与窗口（digest.ts）。
 *
 * 覆盖：窗口计算（首份往前 24 小时 / 有上一份接着它的 window_end / 同一天重跑不算上一份 /
 * 历史补抓排除 / 已删除排除 / 空窗口）、页头读写往返、上一份的提要（去角标）、主题总结页头的
 * relations.parent 解析。
 */

import { describe, it, expect } from 'vitest';

import {
  digestOutline,
  isDigestDate,
  localDate,
  parentTopicsOf,
  parseDigestFile,
  previousDigest,
  resolveDigestWindow,
  serializeDigest,
  windowIsEmpty,
  windowItems,
  windowPeriod,
} from '../digest.js';
import type { McpDigestEntry } from '../types.js';
import { feedItem } from './stubs.js';

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 9, 0, 0, 0);

function entry(date: string, windowEnd: number | null, editedByUser = false): McpDigestEntry {
  return {
    date,
    meta: { date, windowStart: null, windowEnd, generatedAt: null, generator: 'claude-scheduled', editedByUser },
  };
}

describe('速递窗口', () => {
  const MINUTE = 60 * 1000;
  // T0 落在整分钟上；窗口两端都含、对齐到整分钟：start 是某分钟的 :00，end 是某分钟的 :59.999
  const endOf = (ms: number) => Math.floor(ms / MINUTE) * MINUTE + MINUTE - 1;
  const TODAY = localDate(T0);

  it('首份：没有上一份 → 截至最晚到达那一分钟的末尾，往前 24 小时', () => {
    const window = resolveDigestWindow(TODAY, null, T0 + 30_000, T0 + 999);
    expect(window).toEqual({ start: T0 - 24 * HOUR, end: endOf(T0) });
  });

  it('有上一份 → 从它的 window_end 的下一刻所在那一分钟接着往后，到最晚到达的那条', () => {
    const prev = previousDigest('2026-10-10', [entry('2026-10-09', T0 - 5 * HOUR - 1)]);
    expect(resolveDigestWindow(TODAY, prev, T0, T0)).toEqual({ start: T0 - 5 * HOUR, end: endOf(T0) });
    // 老速递的 window_end 不在分钟边界上：宁可和上一份重叠不到一分钟，也不漏
    const legacy = previousDigest('2026-10-10', [entry('2026-10-09', T0 - 5 * HOUR + 27_000)]);
    expect(resolveDigestWindow(TODAY, legacy, T0, T0).start).toBe(T0 - 5 * HOUR);
  });

  it('同一天重跑：今天那份不算上一份，窗口仍按更早那份的截至时间算', () => {
    const digests = [entry('2026-10-08', T0 - 30 * HOUR - 1), entry('2026-10-09', T0 - 2 * HOUR)];
    const prev = previousDigest('2026-10-09', digests);
    expect(prev?.date).toBe('2026-10-08');
    expect(resolveDigestWindow(TODAY, prev, T0, T0).start).toBe(T0 - 30 * HOUR);
  });

  it('上一份页头读不出 window_end 就跳过它，接再前面那份', () => {
    const prev = previousDigest('2026-10-10', [entry('2026-10-07', T0 - 50 * HOUR), entry('2026-10-09', null)]);
    expect(prev?.date).toBe('2026-10-07');
  });

  it('没有比上一份更晚到达的条目 → 空窗口（end 早于 start）', () => {
    const prev = entry('2026-10-09', T0 - 1);
    expect(windowIsEmpty(resolveDigestWindow(TODAY, prev, T0 - HOUR, T0 + HOUR))).toBe(true);
    expect(windowIsEmpty(resolveDigestWindow(TODAY, prev, null, T0 + HOUR))).toBe(true);
  });

  it('从没生成过、库里也没有条目 → 两头都在此刻、空窗口', () => {
    const window = resolveDigestWindow(TODAY, null, null, T0);
    expect(window.start).toBe(T0);
    expect(windowIsEmpty(window)).toBe(true);
  });

  it('补写往期：结束时间不超过那一天的 23:59（本机时区）', () => {
    const day = localDate(T0 - 48 * HOUR);
    const [year, month, date] = day.split('-').map(Number);
    const dayEnd = new Date(year, month - 1, date + 1).getTime() - 1;
    const window = resolveDigestWindow(day, null, T0, T0);
    expect(window.end).toBe(dayEnd);
    expect(window.start).toBe(Math.floor((dayEnd - 24 * HOUR) / MINUTE) * MINUTE);
  });

  it('窗口写成 period：本机时间到分钟，list 原样认', () => {
    const window = resolveDigestWindow(TODAY, null, T0, T0);
    const at = (ms: number) => {
      const d = new Date(ms);
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${localDate(ms)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    expect(windowPeriod(window)).toBe(`${at(T0 - 24 * HOUR)}..${at(T0)}`);
  });

  it('入选：两端都含、排除已删除、排除历史补抓（发布早于起点 48 小时）', () => {
    const window = { start: T0 - 24 * HOUR, end: T0 };
    const items = [
      feedItem({ id: 'edge-start', fetchedAt: T0 - 24 * HOUR }),
      feedItem({ id: 'in', fetchedAt: T0 - HOUR, publishedAt: T0 - 2 * HOUR }),
      feedItem({ id: 'edge-end', fetchedAt: T0 }),
      feedItem({ id: 'after', fetchedAt: T0 + 1 }),
      feedItem({ id: 'ignored', fetchedAt: T0 - HOUR, status: 'ignored' }),
      feedItem({ id: 'backfill', fetchedAt: T0 - HOUR, publishedAt: T0 - 24 * HOUR - 49 * HOUR }),
      feedItem({ id: 'just-old', fetchedAt: T0 - HOUR, publishedAt: T0 - 24 * HOUR - 47 * HOUR }),
      feedItem({ id: 'undated', fetchedAt: T0 - HOUR, publishedAt: null }),
      feedItem({ id: 'seen', fetchedAt: T0 - HOUR, status: 'seen' }),
    ];
    expect(windowItems(items, window).map(item => item.id))
      .toEqual(['edge-start', 'in', 'edge-end', 'just-old', 'undated', 'seen']);
  });
});

describe('速递文件', () => {
  it('页头写出来再读回去，时间与编辑标记都对得上', () => {
    const text = serializeDigest(
      { date: '2026-10-09', windowStart: T0 - HOUR, windowEnd: T0, generatedAt: T0 + HOUR, generator: 'claude-scheduled' },
      '\n今日总结[[feed:abc]]\n\n',
    );
    expect(text).toBe([
      '---',
      'kind: digest',
      'date: 2026-10-09',
      `window_start: ${new Date(T0 - HOUR).toISOString()}`,
      `window_end: ${new Date(T0).toISOString()}`,
      `generated_at: ${new Date(T0 + HOUR).toISOString()}`,
      'generator: claude-scheduled',
      'edited_by_user: false',
      '---',
      '今日总结[[feed:abc]]',
      '',
    ].join('\n'));

    const { meta, body } = parseDigestFile(text.replace('edited_by_user: false', 'edited_by_user: true'), '2026-10-09');
    expect(meta).toEqual({
      date: '2026-10-09', windowStart: T0 - HOUR, windowEnd: T0, generatedAt: T0 + HOUR,
      generator: 'claude-scheduled', editedByUser: true,
    });
    expect(body).toBe('今日总结[[feed:abc]]\n');
  });

  it('没有页头的按没生成过窗口、没编辑过处理', () => {
    expect(parseDigestFile('手写的一段', '2026-10-01').meta).toMatchObject({ windowEnd: null, editedByUser: false });
  });

  it('上一份的提要：今日总结段与各节第一句，角标全部去掉', () => {
    const outline = digestOutline([
      '美债收益率继续走高[[feed:aaaa1111-full]]，[[美债]]相关。',
      '',
      '## AI科技',
      '- Claude 发布新模型。大家都在讨论[[feed:bbbb]]',
      '',
      '## 其余',
      '还有几条零碎更新。',
    ].join('\n'));
    expect(outline.summary).toBe('美债收益率继续走高，美债相关。');
    expect(outline.sections).toEqual([
      { heading: 'AI科技', first: 'Claude 发布新模型。' },
      { heading: '其余', first: '还有几条零碎更新。' },
    ]);
  });

  it('日期：YYYY-MM-DD 且真有这一天；本机时区自然日', () => {
    expect(isDigestDate('2026-10-09')).toBe(true);
    expect(isDigestDate('2026-02-30')).toBe(false);
    expect(isDigestDate('2026-10-9')).toBe(false);
    expect(localDate(new Date(2026, 9, 9, 23, 59).getTime())).toBe('2026-10-09');
  });
});

describe('主题总结页头的 relations.parent', () => {
  it('块状列表、行内数组、带 [[ ]] 与引号的都认', () => {
    expect(parentTopicsOf('---\nrelations:\n  parent:\n    - 美债\n    - "[[AI 安全]]"\n  related: []\n---\n正文'))
      .toEqual(['美债', 'AI 安全']);
    expect(parentTopicsOf('---\nrelations:\n  parent: [美债, AI]\n---\n')).toEqual(['美债', 'AI']);
    expect(parentTopicsOf('---\nrelations:\n  parent: []\n---\n')).toEqual([]);
  });

  it('没有页头 / 没有 relations / parent 不在 relations 底下 → 空', () => {
    expect(parentTopicsOf('正文')).toEqual([]);
    expect(parentTopicsOf('---\nstatus: 未解答\n---\n')).toEqual([]);
    expect(parentTopicsOf('---\nparent:\n  - 美债\n---\n')).toEqual([]);
  });
});
